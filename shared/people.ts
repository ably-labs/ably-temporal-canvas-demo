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
 * The bell in the app is the one switch for notifications, and the canvas is where it is kept. A
 * browser with the bell on keeps its device id on the canvas, under a key with its client id, and
 * takes it off when the bell is turned off. An agent reads it at the moment it is about to notify
 * someone, and from nowhere else: no key means no notification. The key stays after the person
 * has left, so an agent can reach them whenever it finishes a turn.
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

/**
 * Who is told how a turn went: everyone the agent has worked for, and everyone who was on the
 * canvas when the turn began, who has the bell on and is not on the canvas now. Someone whose
 * browser is on the canvas in another tab, as another person, is on the canvas too.
 */
export function peopleToNotify(input: {
  /** The people the agent has worked for. */
  known: readonly Person[];
  /** Who was on the canvas when the turn began. */
  atStart: readonly Person[];
  /** Who is on the canvas now. */
  present: readonly Person[];
  /** The device of each person with the bell on, by client id. */
  devices: Readonly<Record<string, string>>;
}): Array<Person & { deviceId: string }> {
  const candidates = new Map<string, Person>();
  for (const person of [...input.known, ...input.atStart]) candidates.set(person.clientId, person);
  const devicesHere = new Set(input.present.map((member) => input.devices[member.clientId]).filter(Boolean));
  const away: Array<Person & { deviceId: string }> = [];
  for (const person of candidates.values()) {
    const deviceId = input.devices[person.clientId];
    if (!deviceId || devicesHere.has(deviceId)) continue;
    if (input.present.some((member) => member.clientId === person.clientId)) continue;
    away.push({ clientId: person.clientId, name: person.name, deviceId });
  }
  return away;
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
