/**
 * The people an agent has worked for, and the notification it can send one of them.
 * This module must stay free of I/O and Node APIs: the Temporal workflow bundle imports it.
 */
import type { PromptUser } from './protocol.js';

/** Someone who has asked an agent for something. */
export interface Person {
  clientId: string;
  name: string;
  /** The device their browser registered for push notifications, if they turned them on. */
  deviceId?: string;
}

export const MAX_PEOPLE = 20;
export const MAX_NOTIFICATION_LENGTH = 200;

/**
 * Adds someone to the people an agent has worked for, or brings what it knows about them up to
 * date, most recent last. Their latest request says how to reach them: one that comes without a
 * device means they have turned notifications off.
 */
export function rememberPerson(people: readonly Person[], user: PromptUser): Person[] {
  const person: Person = { clientId: user.clientId, name: user.name, ...(user.deviceId ? { deviceId: user.deviceId } : {}) };
  return [...people.filter((other) => other.clientId !== user.clientId), person].slice(-MAX_PEOPLE);
}

const normalise = (name: string) => name.trim().toLowerCase();

/** The person an agent means by a name. Of two people with one name, the one who asked last. */
export function findPerson(people: readonly Person[], name: string): Person | undefined {
  return [...people].reverse().find((person) => normalise(person.name) === normalise(name));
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
