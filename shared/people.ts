/**
 * The people an agent has worked for, and the notification it can send one of them.
 * This module must stay free of I/O and Node APIs: the Temporal workflow bundle imports it.
 */
import type { PromptUser } from './protocol.js';

/** Someone who has asked an agent for something, or who was on the canvas while it worked. */
export interface Person {
  clientId: string;
  name: string;
}

/** Someone on the canvas now, with the device their browser is, if it is registered for notifications. */
export interface PresentPerson extends Person {
  /**
   * Says which browser this is, and not whether this person wants notifications: two people who
   * share a browser have the same device, and each has their own bell.
   */
  deviceId?: string;
}

export const MAX_PEOPLE = 20;
export const MAX_NOTIFICATION_LENGTH = 200;

/** Adds someone to the people an agent has worked for, or brings their name up to date, most recent last. */
export function rememberPerson(people: readonly Person[], user: PromptUser): Person[] {
  const person: Person = { clientId: user.clientId, name: user.name };
  return [...people.filter((other) => other.clientId !== user.clientId), person].slice(-MAX_PEOPLE);
}

const normalise = (name: string) => name.trim().toLowerCase();

/** The person an agent means by a name. Of two people with one name, the one who asked last. */
export function findPerson(people: readonly Person[], name: string): Person | undefined {
  return [...people].reverse().find((person) => normalise(person.name) === normalise(name));
}

/** The form of the id a browser has as a device registered for push notifications. */
export const DEVICE_ID = /^[A-Za-z0-9_-]{8,64}$/;

/**
 * The bell in the app belongs to a person, and the canvas is where it is kept. While someone's
 * bell is on, their browser keeps its device id on the canvas under a key with their client id,
 * and takes it off when they turn the bell off. An agent reads it at the moment it is about to
 * notify someone, and from nowhere else: no key means that person is not notified. The key stays
 * after the person has left, so an agent can reach them whenever it finishes a turn.
 *
 * Several people can use one browser, so several keys can hold one device. A device is notified
 * only when nobody at all is on the canvas on it.
 */
export const DEVICE_KEY_PREFIX = 'device_';

export function deviceKey(clientId: string): string {
  return `${DEVICE_KEY_PREFIX}${clientId}`;
}

/** The device of each person with notifications on, by client id, from the compact form of the channel object. */
export function parseDevices(root: unknown): Record<string, string> {
  const value = root && typeof root === 'object' ? (root as Record<string, unknown>) : {};
  const devices: Record<string, string> = {};
  for (const [key, raw] of Object.entries(value)) {
    if (key.startsWith(DEVICE_KEY_PREFIX) && typeof raw === 'string' && DEVICE_ID.test(raw)) devices[key.slice(DEVICE_KEY_PREFIX.length)] = raw;
  }
  return devices;
}

/** The devices that have someone on the canvas now, whether or not that person has the bell on. */
export function devicesOnCanvas(present: readonly PresentPerson[], devices: Readonly<Record<string, string>>): Set<string> {
  const here = new Set<string>();
  for (const member of present) {
    // What the browser says of itself in presence, and what it keeps on the canvas for this person.
    for (const deviceId of [member.deviceId, devices[member.clientId]]) if (deviceId) here.add(deviceId);
  }
  return here;
}

/**
 * Whether one person can be notified now, and on which device. They are not if their bell is off,
 * if they are on the canvas, or if anyone is on the canvas on their device: whoever is at that
 * browser can see the canvas, and a notification there would be for the wrong moment.
 */
export function deviceToNotify(
  person: Person,
  present: readonly PresentPerson[],
  devices: Readonly<Record<string, string>>,
): { deviceId: string } | { reason: 'bell-off' | 'on-canvas' | 'device-on-canvas' } {
  if (present.some((member) => member.clientId === person.clientId)) return { reason: 'on-canvas' };
  const deviceId = devices[person.clientId];
  if (!deviceId) return { reason: 'bell-off' };
  if (devicesOnCanvas(present, devices).has(deviceId)) return { reason: 'device-on-canvas' };
  return { deviceId };
}

/**
 * Who is told how a turn went. The people it may concern are everyone the agent has worked for,
 * and everyone who was on the canvas when the turn began. A device is notified when at least one
 * of them has the bell on for it and nobody is on the canvas on it. It is notified once, however
 * many of them share it: for the person who asked, if they are one of them, and otherwise for the
 * one the agent worked for last.
 */
export function peopleToNotify(input: {
  /** The people the agent has worked for, most recent last. */
  known: readonly Person[];
  /** Who was on the canvas when the turn began. */
  atStart: readonly Person[];
  /** Who is on the canvas now. */
  present: readonly PresentPerson[];
  /** The device of each person with the bell on, by client id. */
  devices: Readonly<Record<string, string>>;
  /** The client id of the person who asked for the turn, if a person did. */
  askedBy?: string;
  /** Devices already notified in this turn. */
  alreadyNotified?: ReadonlySet<string>;
}): Array<Person & { deviceId: string }> {
  // Later entries win a device, so they go in order of who the notification should be for.
  const candidates = new Map<string, Person>();
  for (const person of [...input.atStart, ...input.known]) {
    candidates.delete(person.clientId);
    candidates.set(person.clientId, { clientId: person.clientId, name: person.name });
  }
  const asked = input.askedBy ? candidates.get(input.askedBy) : undefined;
  if (asked) {
    candidates.delete(asked.clientId);
    candidates.set(asked.clientId, asked);
  }
  const byDevice = new Map<string, Person & { deviceId: string }>();
  for (const person of candidates.values()) {
    const outcome = deviceToNotify(person, input.present, input.devices);
    if ('deviceId' in outcome && !input.alreadyNotified?.has(outcome.deviceId)) byDevice.set(outcome.deviceId, { ...person, deviceId: outcome.deviceId });
  }
  return [...byDevice.values()];
}

/** The people who are not in the canvas's presence set, so cannot see what the agent does. */
export function peopleAway(people: readonly Person[], presentClientIds: readonly string[]): Person[] {
  return people.filter((person) => !presentClientIds.includes(person.clientId));
}

/** The client ids the browsers of this demo pick for themselves. */
export const CLIENT_ID = /^user-[a-z0-9]{6,32}$/;

export interface NotificationData {
  /** The canvas to open when the notification is pressed. */
  canvas: string;
  /** The agent whose chat to open. */
  agent: string;
  /** The client id of the person notified, so that the link brings them back as themselves. */
  user: string;
  /** One per notification: the same one sent twice replaces itself on the device. */
  tag: string;
}

/** The push payload for a notification from an agent, in the form Ably's push API takes. */
export function buildNotification(input: {
  agentName: string;
  canvasId: string;
  agentId: string;
  /** The client id of the person the notification is for. */
  clientId: string;
  message: string;
  tag: string;
}): {
  notification: { title: string; body: string };
  data: NotificationData;
} {
  return {
    notification: { title: `${input.agentName} · ${input.canvasId}`, body: input.message.trim().slice(0, MAX_NOTIFICATION_LENGTH) },
    data: { canvas: input.canvasId, agent: input.agentId, user: input.clientId, tag: input.tag },
  };
}
