import { describe, expect, it } from 'vitest';
import { buildSystemPrompt } from '../../shared/agent-prompt';
import { buildNotification, deviceKey, findPerson, MAX_PEOPLE, parseDevices, peopleAway, peopleToNotify, type Person, rememberPerson } from '../../shared/people';
import { validatePrompt } from '../../shared/protocol';

const tess: Person = { clientId: 'user-tess', name: 'Tess', deviceId: 'device-0001' };
const omar: Person = { clientId: 'user-omar', name: 'Omar' };

describe('the people an agent has worked for', () => {
  it('remembers each person once, most recent last', () => {
    const people = rememberPerson(rememberPerson([tess], omar), tess);
    expect(people).toEqual([omar, tess]);
  });

  it('takes how to reach someone from their latest request', () => {
    // Tess turned notifications off: her next request comes without a device.
    expect(rememberPerson([tess], { clientId: tess.clientId, name: 'Tess' })).toEqual([{ clientId: tess.clientId, name: 'Tess' }]);
    expect(rememberPerson([omar], { ...omar, deviceId: 'device-0002' })[0].deviceId).toBe('device-0002');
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
  const ravi: Person = { clientId: 'user-ravi', name: 'Ravi', deviceId: 'device-0003' };

  it('reads the devices that browsers keep on the canvas, and nothing else', () => {
    const root = { [deviceKey('user-tess')]: 'device-0001', [deviceKey('user-omar')]: 'no', [deviceKey('user-ravi')]: 7, shape_a1: {}, background: '#ffffff' };
    expect(parseDevices(root)).toEqual({ 'user-tess': 'device-0001' });
    expect(parseDevices(undefined)).toEqual({});
  });

  it('tells everyone the agent has worked for who is away, whoever began the turn', () => {
    // Nobody was on the canvas when the turn began: the agent acted on a change by itself.
    expect(peopleToNotify({ known: [tess, omar], atStart: [], present: [], devices: {} })).toEqual([tess]);
  });

  it('tells nobody who is on the canvas', () => {
    expect(peopleToNotify({ known: [tess], atStart: [tess, ravi], present: [tess, ravi], devices: {} })).toEqual([]);
  });

  it('tells someone who was only watching when the turn began, and has left', () => {
    expect(peopleToNotify({ known: [], atStart: [ravi], present: [], devices: {} })).toEqual([ravi]);
  });

  it('reaches someone through the device on the canvas, which is newer than their last request', () => {
    const devices = { [omar.clientId]: 'device-0002', [tess.clientId]: 'device-0009' };
    expect(peopleToNotify({ known: [tess, omar], atStart: [], present: [], devices })).toEqual([
      { ...tess, deviceId: 'device-0009' },
      { ...omar, deviceId: 'device-0002' },
    ]);
  });

  it('tells each person once', () => {
    expect(peopleToNotify({ known: [tess], atStart: [{ clientId: tess.clientId, name: 'Tess' }], present: [], devices: {} })).toEqual([tess]);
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

describe('the device a request carries', () => {
  const prompt = { id: 'prompt-0001', text: 'Hello', target: { type: 'canvas' }, user: { clientId: 'user-tess', name: 'Tess' } };

  it('is kept when it looks like a device id', () => {
    expect(validatePrompt({ ...prompt, user: { ...prompt.user, deviceId: '01HZX3K9Q2M4N6P8R0T2V4W6Y8' } }).user.deviceId).toBe('01HZX3K9Q2M4N6P8R0T2V4W6Y8');
  });

  it('is dropped when it does not', () => {
    expect(validatePrompt(prompt).user).toEqual(prompt.user);
    expect(validatePrompt({ ...prompt, user: { ...prompt.user, deviceId: 'not a device!' } }).user).toEqual(prompt.user);
    expect(validatePrompt({ ...prompt, user: { ...prompt.user, deviceId: 42 } }).user).toEqual(prompt.user);
  });
});
