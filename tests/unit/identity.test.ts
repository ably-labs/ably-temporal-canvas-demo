import { describe, expect, it } from 'vitest';
import { type Identity, MAX_KNOWN_IDENTITIES, rememberIdentity, resolveIdentity } from '../../shared/identity';

const tess: Identity = { clientId: 'user-tess0001', name: 'Calm Otter', color: '#ef4444' };
const fresh: Identity = { clientId: 'user-fresh001', name: 'Keen Wren', color: '#3b82f6' };

describe('who a tab is', () => {
  it('is a new person in a new tab', () => {
    expect(resolveIdentity({ requested: null, current: undefined, known: {}, fresh })).toEqual(fresh);
  });

  it('stays the same person over a reload', () => {
    expect(resolveIdentity({ requested: null, current: tess, known: {}, fresh })).toEqual(tess);
  });

  it('is the person a notification link names, as the browser remembers them', () => {
    const known = rememberIdentity({}, tess);
    expect(resolveIdentity({ requested: tess.clientId, current: undefined, known, fresh })).toEqual(tess);
    // Even in a tab that was someone else.
    expect(resolveIdentity({ requested: tess.clientId, current: fresh, known, fresh })).toEqual(tess);
  });

  it('takes the client id from the link when the browser has forgotten the rest', () => {
    expect(resolveIdentity({ requested: tess.clientId, current: undefined, known: {}, fresh })).toEqual({ ...fresh, clientId: tess.clientId });
  });

  it('ignores a client id that is not one of ours', () => {
    expect(resolveIdentity({ requested: 'canvas', current: undefined, known: {}, fresh })).toEqual(fresh);
  });

  it('remembers only the most recent identities', () => {
    let known = rememberIdentity({}, tess);
    for (let i = 0; i < MAX_KNOWN_IDENTITIES; i++) known = rememberIdentity(known, { ...fresh, clientId: `user-other${String(i).padStart(3, '0')}` });
    expect(Object.keys(known)).toHaveLength(MAX_KNOWN_IDENTITIES);
    expect(known[tess.clientId]).toBeUndefined();
  });
});
