import { describe, expect, it } from 'vitest';
import { cleanName, findIdentity, type Identity, identityForName, lastName, MAX_KNOWN_IDENTITIES, MAX_NAME_LENGTH, rememberIdentity } from '../../shared/identity';

const tess: Identity = { clientId: 'user-tess0001', name: 'Tess', color: '#ef4444' };
const omar: Identity = { clientId: 'user-omar0001', name: 'Omar', color: '#22c55e' };
const fresh = { clientId: 'user-fresh001', color: '#3b82f6' };

describe('who a tab is without asking', () => {
  it('is nobody yet in a new tab, so the person is asked for their name', () => {
    expect(findIdentity({ requested: null, current: undefined, known: rememberIdentity({}, tess) })).toBeUndefined();
  });

  it('stays the same person over a reload', () => {
    expect(findIdentity({ requested: null, current: tess, known: {} })).toEqual(tess);
  });

  it('is the person a notification link names, as the browser remembers them', () => {
    const known = rememberIdentity({}, tess);
    expect(findIdentity({ requested: tess.clientId, current: undefined, known })).toEqual(tess);
    // Even in a tab that was someone else.
    expect(findIdentity({ requested: tess.clientId, current: omar, known })).toEqual(tess);
  });

  it('asks for a name when the browser does not know the person in the link', () => {
    expect(findIdentity({ requested: tess.clientId, current: undefined, known: {} })).toBeUndefined();
  });

  it('ignores a client id that is not one of ours', () => {
    expect(findIdentity({ requested: 'canvas', current: tess, known: {} })).toEqual(tess);
  });
});

describe('who someone is by the name they type', () => {
  it('is a new person with a name this browser has not had', () => {
    expect(identityForName({ name: 'Tess', requested: null, known: {}, fresh })).toEqual({ ...fresh, name: 'Tess' });
  });

  it('is the same person again with a name this browser has had, whatever the case', () => {
    const known = rememberIdentity(rememberIdentity({}, tess), omar);
    expect(identityForName({ name: ' tess ', requested: null, known, fresh })).toEqual({ ...tess, name: 'tess' });
  });

  it('takes the client id from the link, with the name typed', () => {
    expect(identityForName({ name: 'Tess', requested: tess.clientId, known: {}, fresh })).toEqual({ clientId: tess.clientId, name: 'Tess', color: fresh.color });
  });

  it('tidies the name', () => {
    expect(cleanName('  Tess   of  the   canvas ')).toBe('Tess of the canvas');
    expect(cleanName('x'.repeat(100))).toHaveLength(MAX_NAME_LENGTH);
    expect(cleanName('   ')).toBe('');
  });
});

describe('the identities a browser remembers', () => {
  it('offers the name used last', () => {
    expect(lastName(rememberIdentity(rememberIdentity({}, tess), omar))).toBe('Omar');
    expect(lastName({})).toBe('');
  });

  it('remembers only the most recent', () => {
    let known = rememberIdentity({}, tess);
    for (let i = 0; i < MAX_KNOWN_IDENTITIES; i++) known = rememberIdentity(known, { ...omar, clientId: `user-other${String(i).padStart(3, '0')}` });
    expect(Object.keys(known)).toHaveLength(MAX_KNOWN_IDENTITIES);
    expect(known[tess.clientId]).toBeUndefined();
  });
});
