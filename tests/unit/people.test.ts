import { describe, expect, it } from 'vitest';
import { buildSystemPrompt } from '../../shared/agent-prompt';
import {
  buildNotification,
  deviceKey,
  deviceToNotify,
  findPerson,
  MAX_PEOPLE,
  parseDevices,
  peopleAway,
  peopleToNotify,
  type Person,
  type PresentPerson,
  rememberPerson,
} from '../../shared/people';
import { validatePrompt } from '../../shared/protocol';

const tess: Person = { clientId: 'user-tess', name: 'Tess' };
const omar: Person = { clientId: 'user-omar', name: 'Omar' };

describe('the people an agent has worked for', () => {
  it('remembers each person once, most recent last', () => {
    const people = rememberPerson(rememberPerson([tess], omar), tess);
    expect(people).toEqual([omar, tess]);
  });

  it('keeps the latest name of a person, and nothing of how to reach them', () => {
    expect(rememberPerson([tess], { clientId: tess.clientId, name: 'Tessa' })).toEqual([{ clientId: tess.clientId, name: 'Tessa' }]);
  });

  it('keeps only the most recent people', () => {
    let people: Person[] = [];
    for (let index = 0; index < MAX_PEOPLE + 5; index++) people = rememberPerson(people, { clientId: `user-${index}`, name: `P${index}` });
    expect(people).toHaveLength(MAX_PEOPLE);
    expect(people[0].name).toBe('P5');
  });

  it('finds a person by name, whatever the case, and prefers the one who asked last', () => {
    const otherTess: Person = { clientId: 'user-tess2', name: 'Tess' };
    expect(findPerson([tess, omar], ' omar ')).toBe(omar);
    expect(findPerson([tess, otherTess], 'TESS')).toBe(otherTess);
    expect(findPerson([tess], 'Nobody')).toBeUndefined();
  });

  it('counts as away the people who are not in presence', () => {
    expect(peopleAway([tess, omar], ['user-omar', 'user-else'])).toEqual([tess]);
    expect(peopleAway([tess, omar], [])).toEqual([tess, omar]);
  });
});

describe('who is told how a turn went', () => {
  const ravi: Person = { clientId: 'user-ravi', name: 'Ravi' };
  // Tess and Ravi have the bell on. Omar does not.
  const devices = { [tess.clientId]: 'device-0001', [ravi.clientId]: 'device-0003' };

  it('reads the devices that browsers keep on the canvas, and nothing else', () => {
    const root = { [deviceKey('user-tess')]: 'device-0001', [deviceKey('user-omar')]: 'no', [deviceKey('user-ravi')]: 7, shape_a1: {}, background: '#ffffff' };
    expect(parseDevices(root)).toEqual({ 'user-tess': 'device-0001' });
    expect(parseDevices(undefined)).toEqual({});
  });

  it('tells everyone the agent has worked for who is away with the bell on, whoever began the turn', () => {
    // Nobody was on the canvas when the turn began: the agent acted on a change by itself.
    expect(peopleToNotify({ known: [tess, omar], atStart: [], present: [], devices })).toEqual([{ ...tess, deviceId: 'device-0001' }]);
  });

  it('tells nobody whose bell is off', () => {
    expect(peopleToNotify({ known: [tess, omar], atStart: [ravi], present: [], devices: {} })).toEqual([]);
  });

  it('tells nobody who is on the canvas', () => {
    expect(peopleToNotify({ known: [tess], atStart: [tess, ravi], present: [tess, ravi], devices })).toEqual([]);
  });

  it('tells someone who was only watching when the turn began, and has left', () => {
    expect(peopleToNotify({ known: [], atStart: [ravi], present: [], devices })).toEqual([{ ...ravi, deviceId: 'device-0003' }]);
  });

  it('tells each person once', () => {
    expect(peopleToNotify({ known: [tess], atStart: [tess], present: [], devices })).toEqual([{ ...tess, deviceId: 'device-0001' }]);
  });
});

describe('people who share a device', () => {
  // Tess and Omar use one browser. Ravi has his own.
  const ravi: Person = { clientId: 'user-ravi', name: 'Ravi' };
  const shared = 'device-0001';

  it('leaves the device alone while anyone is on the canvas on it, whatever their own bell says', () => {
    // Tess has the bell on and has left. Omar is on the canvas at the same browser, with his bell off.
    const present: PresentPerson[] = [{ ...omar, deviceId: shared }];
    expect(peopleToNotify({ known: [tess, omar], atStart: [], present, devices: { [tess.clientId]: shared } })).toEqual([]);
    expect(deviceToNotify(tess, present, { [tess.clientId]: shared })).toEqual({ reason: 'device-on-canvas' });
  });

  it('notifies the device when nobody is on it and one of them has the bell on', () => {
    // Omar's bell is off, and both have left. Ravi is on the canvas at another browser.
    const present: PresentPerson[] = [{ ...ravi, deviceId: 'device-0003' }];
    expect(peopleToNotify({ known: [tess, omar], atStart: [], present, devices: { [tess.clientId]: shared } })).toEqual([{ ...tess, deviceId: shared }]);
  });

  it('notifies the device once when both have the bell on, for the one who asked', () => {
    const devices = { [tess.clientId]: shared, [omar.clientId]: shared };
    expect(peopleToNotify({ known: [tess, omar], atStart: [], present: [], devices, askedBy: tess.clientId })).toEqual([{ ...tess, deviceId: shared }]);
    expect(peopleToNotify({ known: [tess, omar], atStart: [], present: [], devices, askedBy: omar.clientId })).toEqual([{ ...omar, deviceId: shared }]);
  });

  it('notifies it for the one the agent worked for last, when the agent began the turn itself', () => {
    const devices = { [tess.clientId]: shared, [omar.clientId]: shared };
    expect(peopleToNotify({ known: [tess, omar], atStart: [], present: [], devices })).toEqual([{ ...omar, deviceId: shared }]);
  });

  it('does not notify a device the agent has notified already in the turn', () => {
    const devices = { [tess.clientId]: shared, [omar.clientId]: shared, [ravi.clientId]: 'device-0003' };
    expect(peopleToNotify({ known: [tess, omar, ravi], atStart: [], present: [], devices, alreadyNotified: new Set([shared]) })).toEqual([{ ...ravi, deviceId: 'device-0003' }]);
  });

  it('counts a device as on the canvas from a bell kept there too', () => {
    // Omar's browser has not said which device it is, but his bell on the canvas does.
    const devices = { [tess.clientId]: shared, [omar.clientId]: shared };
    expect(peopleToNotify({ known: [tess], atStart: [], present: [omar], devices })).toEqual([]);
  });

  it('says why one person cannot be notified', () => {
    expect(deviceToNotify(tess, [tess], { [tess.clientId]: shared })).toEqual({ reason: 'on-canvas' });
    expect(deviceToNotify(omar, [], { [tess.clientId]: shared })).toEqual({ reason: 'bell-off' });
    expect(deviceToNotify(tess, [], { [tess.clientId]: shared })).toEqual({ deviceId: shared });
  });
});

describe('a notification from an agent', () => {
  it('says who it is from and where, and carries what the service worker needs to open the chat', () => {
    const payload = buildNotification({ agentName: 'Pixel', canvasId: 'main', agentId: 'ag3nt001', clientId: 'user-tess', message: ' The house is drawn. ', tag: 'call-1' });
    expect(payload).toEqual({
      notification: { title: 'Pixel · main', body: 'The house is drawn.' },
      data: { canvas: 'main', agent: 'ag3nt001', user: 'user-tess', tag: 'call-1' },
    });
  });

  it('cuts a long message short', () => {
    const payload = buildNotification({ agentName: 'Pixel', canvasId: 'main', agentId: 'ag3nt001', clientId: 'user-tess', message: 'x'.repeat(500), tag: 't' });
    expect(payload.notification.body).toHaveLength(200);
  });
});

describe('what an agent is told about notifications', () => {
  it('tells an agent on the canvas who has left, and how to reach them', () => {
    const system = buildSystemPrompt(['Omar'], { name: 'Pixel', embodied: true }, ['Tess']);
    expect(system).toContain('notify_person');
    expect(system).toContain('People on the canvas right now: Omar.');
    expect(system).toContain('People you have worked for who are not on the canvas right now: Tess.');
  });

  it('says nothing of it to the canvas agent, which has no such tool', () => {
    expect(buildSystemPrompt(['Omar'])).not.toContain('notify_person');
  });
});

describe('who a request is from', () => {
  const prompt = { id: 'prompt-0001', text: 'Hello', target: { type: 'canvas' }, user: { clientId: 'user-tess', name: 'Tess' } };

  it('carries a client id and a name, and nothing else', () => {
    expect(validatePrompt({ ...prompt, user: { ...prompt.user, deviceId: '01HZX3K9Q2M4N6P8R0T2V4W6Y8' } }).user).toEqual(prompt.user);
  });
});
