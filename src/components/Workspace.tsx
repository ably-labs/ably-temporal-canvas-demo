import { useCallback, useEffect, useState } from 'react';
import { useSpace } from '@ably/spaces/react';
import type { AgentActor } from '../../shared/canvas';
import { CANVAS_AGENT_NAME, isValidAgentId } from '../../shared/config';
import type { PromptInput, PromptTarget, StoredConversation } from '../../shared/protocol';
import { useAgentFeed } from '../hooks/useAgentFeed';
import { useCanvas } from '../hooks/useCanvas';
import { matchesQuery, useMediaQuery, WIDE_QUERY } from '../hooks/useMediaQuery';
import { type PushState, usePushNotifications } from '../hooks/usePushNotifications';
import { STARTERS } from '../../shared/starters';
import { newAgentId, suggestAgentColor } from '../lib/agents';
import { addAgent, removeAgent, sendPrompt, setModel, suggestAgents } from '../lib/api';
import type { Identity } from '../lib/identity';
import { promptUser, registeredDeviceId } from '../lib/push';
import { AgentChat } from './AgentChat';
import { AgentPanel } from './AgentPanel';
import { AvatarStack, RobotIcon, SparkleIcon } from './AvatarStack';
import { Canvas } from './Canvas';
import { ModelPicker } from './ModelPicker';

interface Props {
  canvasId: string;
  channelName: string;
  identity: Identity;
  /** The conversation with the canvas's own agent, as its workflow has stored it. */
  stored: StoredConversation;
  loadError?: string;
}

export function Workspace({ canvasId, channelName, identity, stored, loadError }: Props) {
  // The feed subscribes to the channel before `useCanvas` attaches it, so the rewind is not missed.
  const canvasFeed = useAgentFeed(channelName, stored);

  const canvas = useCanvas();
  const { space } = useSpace();
  const [notice, setNotice] = useState<string | null>(
    loadError ? `Earlier agent activity could not be loaded: ${loadError}` : null,
  );
  /** The agent whose chat is open. Null is the canvas's own agent, which has no sprite. */
  const [activeAgentId, setActiveAgentId] = useState<string | null>(agentFromUrl);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  /** The jobs this browser has just given to new agents, to show in their chats at once. */
  const [firstPrompts, setFirstPrompts] = useState<Record<string, PromptInput>>({});
  /** In a wide window the chat drawer sits beside the canvas. In a narrow one it covers the canvas. */
  const wide = useMediaQuery(WIDE_QUERY);
  /** Whether the chat drawer is open. A wide window remembers the choice. */
  const [chatOpen, setChatOpen] = useState(() => readChatOpen() || agentFromUrl() !== null);
  const showChat = useCallback((open: boolean) => {
    setChatOpen(open);
    // A drawer that covers the canvas starts closed on every visit, so there is nothing to remember.
    if (!matchesQuery(WIDE_QUERY)) return;
    try {
      localStorage.setItem(CHAT_OPEN_KEY, open ? '1' : '0');
    } catch {
      // Storage is unavailable: the choice lasts until the page reloads.
    }
  }, []);
  /** Opens an agent's chat, and the drawer with it if it is collapsed. */
  const openAgent = useCallback(
    (agentId: string | null) => {
      setActiveAgentId(agentId);
      showChat(true);
    },
    [showChat],
  );

  const push = usePushNotifications(identity.clientId, setNotice);

  // Enter the space, so this user appears in everyone's avatar stack and can share a cursor.
  useEffect(() => {
    if (!space) return;
    const deviceId = registeredDeviceId();
    space.enter({ name: identity.name, color: identity.color, kind: 'user', ...(deviceId ? { deviceId } : {}) }).catch((error) => {
      console.error('[space] enter failed', error);
    });
    return () => {
      space.leave().catch(() => undefined);
    };
  }, [space, identity]);
  // The profile says which device this browser is, once anyone using it has turned the bell on.
  // That is so an agent can see that someone is at this browser, and leave it alone: it says
  // nothing of whether this person wants notifications, which is their own bell, below.
  const browserDevice = push.deviceId;
  useEffect(() => {
    if (!space) return;
    // Fails before the space has been entered, and entering sends the same profile anyway.
    space
      .updateProfileData({ name: identity.name, color: identity.color, kind: 'user', ...(browserDevice ? { deviceId: browserDevice } : {}) })
      .catch(() => undefined);
  }, [space, identity, browserDevice]);

  const { agents } = canvas;
  const activeAgent = agents.find((agent) => agent.id === activeAgentId);
  // The open chat's agent was removed, here or by someone else: fall back to the canvas's own agent.
  useEffect(() => {
    if (activeAgentId && canvas.ready && !activeAgent && !firstPrompts[activeAgentId]) setActiveAgentId(null);
  }, [activeAgentId, activeAgent, canvas.ready, firstPrompts]);

  // This person's bell is kept on the canvas: the browser's device id, under their client id,
  // while it is on, and nothing while it is off. An agent reads it there when it finishes a turn,
  // so the bell as it stands at that moment decides whether this person is notified. The key
  // outlasts the tab, which is how an agent reaches someone who has gone. Someone else who uses
  // this browser has a key of their own.
  const { setDevice, ready: canvasReady } = canvas;
  useEffect(() => {
    if (!canvasReady || (push.state !== 'on' && push.state !== 'off')) return;
    setDevice(identity.clientId, push.state === 'on' ? browserDevice : undefined);
  }, [canvasReady, setDevice, identity.clientId, push.state, browserDevice]);
  const target: PromptTarget = selectedIds.length > 0 ? { type: 'shapes', shapeIds: selectedIds } : { type: 'canvas' };

  const askCanvasAgent = async (text: string) => {
    const prompt: PromptInput = { id: crypto.randomUUID(), text, target, user: promptUser(identity) };
    canvasFeed.addLocalPrompt(prompt);
    try {
      await sendPrompt(canvasId, prompt);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'The request failed';
      canvasFeed.markFailed(prompt.id, message);
      setNotice(message);
    }
  };

  /** Puts an agent on the canvas: its sprite at once, in LiveObjects, and then its workflow. */
  const createAgent = useCallback(
    async (placed: { name: string; x: number; y: number; model: string }, jobText: string) => {
      const agent: AgentActor = {
        id: newAgentId(),
        ...placed,
        color: suggestAgentColor(agents.map((existing) => existing.color)),
        status: 'thinking',
        statusText: 'Getting started',
        goal: '',
        notes: '',
      };
      // The job is about where the agent stands, and becomes the first message of its chat.
      const job: PromptInput = { id: crypto.randomUUID(), text: jobText, target: { type: 'point', x: agent.x, y: agent.y }, user: promptUser(identity) };
      canvas.addAgent(agent);
      setFirstPrompts((previous) => ({ ...previous, [agent.id]: job }));
      // In a narrow window the drawer would cover the new agent, so its chat waits behind the chat button.
      if (matchesQuery(WIDE_QUERY)) openAgent(agent.id);
      else setActiveAgentId(agent.id);
      try {
        const { id, name, x, y, color, model } = agent;
        await addAgent(canvasId, { id, name, x, y, color, model }, job);
      } catch (error) {
        canvas.removeAgent(agent.id);
        setActiveAgentId(null);
        setNotice(error instanceof Error ? error.message : 'The agent could not be added');
      }
    },
    [agents, canvas, canvasId, identity, openAgent],
  );

  const dismissAgent = async (agent: AgentActor) => {
    setActiveAgentId(null);
    // Take the sprite off at once. The canvas's workflow then cancels the agent's workflow.
    canvas.removeAgent(agent.id);
    try {
      await removeAgent(canvasId, agent.id);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'The agent could not be removed');
    }
  };

  /**
   * Changes the model an agent uses. The choice is written to LiveObjects, so everyone sees it,
   * and sent to the agent's workflow, which uses it from its next model call on.
   */
  const chooseModel = async (model: string, agent?: AgentActor) => {
    const previous = agent ? agent.model : canvas.canvasAgentModel;
    const record = (value: string) => (agent ? canvas.setAgentModel(agent.id, value) : canvas.setCanvasAgentModel(value));
    record(model);
    try {
      await setModel(canvasId, model, agent?.id);
    } catch (error) {
      // The workflow did not get the change, so do not show it as made.
      record(previous);
      setNotice(error instanceof Error ? error.message : 'The model could not be changed');
    }
  };

  const canvasAgentBusy = canvasFeed.turns.some((turn) => turn.status === 'running' || turn.status === 'pending');
  const anyAgentBusy = canvasAgentBusy || agents.some((agent) => agent.status !== 'idle');
  const chatButton = (
    <button
      onClick={() => showChat(true)}
      aria-label="Show chat"
      aria-expanded={false}
      aria-controls="agent-panel"
      title="Show chat"
      data-testid="expand-chat"
      className="relative grid h-9 w-9 shrink-0 place-items-center rounded-md text-slate-600 hover:bg-slate-100"
    >
      <ChatIcon />
      {anyAgentBusy && <span className="absolute top-1 right-1 h-2 w-2 animate-pulse rounded-full bg-emerald-400" aria-label="An agent is working" />}
    </button>
  );

  return (
    <div className="flex h-full flex-col">
      <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-slate-200 bg-white px-3 sm:px-4">
        <div className="flex min-w-0 items-center gap-3">
          <div className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-slate-900 text-sm font-semibold text-white">C</div>
          <div className="min-w-0 leading-tight">
            <h1 className="truncate text-sm font-semibold">Shared canvas</h1>
            <p className="truncate text-xs text-slate-500" data-testid="canvas-id">
              {canvasId} · {canvas.canvas.shapes.length} shape{canvas.canvas.shapes.length === 1 ? '' : 's'}
              {agents.length > 0 && ` · ${agents.length} agent${agents.length === 1 ? '' : 's'}`}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <AvatarStack selfClientId={identity.clientId} agents={agents} onOpenAgent={openAgent} />
          {push.state !== 'unsupported' && <NotifyButton state={push.state} onClick={push.toggle} />}
          {/* In a narrow window there is no room for the rail, so the chat button is here. */}
          {!wide && !chatOpen && chatButton}
        </div>
      </header>

      {(notice || canvas.error) && (
        <div className="flex items-center justify-between gap-3 bg-red-50 px-3 py-2 text-sm text-red-800 sm:px-4" role="alert">
          <span>{notice ?? `Canvas state is unavailable: ${canvas.error}`}</span>
          {notice && (
            <button className="font-medium underline" onClick={() => setNotice(null)}>
              Dismiss
            </button>
          )}
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        <main className="canvas-surround relative min-w-0 flex-1 p-2 sm:p-4 lg:p-6">
          <Canvas
            api={canvas}
            identity={identity}
            activeAgentId={activeAgentId}
            onOpenAgent={openAgent}
            onAddAgent={createAgent}
            onSuggestAgents={(signal) => suggestAgents(canvasId, agents.map((existing) => existing.name), signal)}
            onSelectionChange={setSelectedIds}
          />
        </main>

        {wide && !chatOpen && (
          // The collapsed drawer: a rail that opens it again, and shows whether any agent is working.
          <div className="flex w-11 shrink-0 flex-col items-center border-l border-slate-200 bg-white py-2" data-testid="agent-rail">
            {chatButton}
          </div>
        )}

        {/* In a narrow window the open drawer covers the canvas. A press beside it closes it. */}
        {!wide && chatOpen && (
          <div className="fixed inset-0 z-30 bg-slate-900/30" data-testid="chat-backdrop" aria-hidden="true" onClick={() => showChat(false)} />
        )}

        {/* The drawer stays mounted while collapsed, so the open chat keeps its place and its feed. */}
        <aside
          id="agent-panel"
          className={`${chatOpen ? 'flex' : 'hidden'} shrink-0 flex-col border-l border-slate-200 bg-white max-lg:fixed max-lg:inset-y-0 max-lg:right-0 max-lg:z-40 max-lg:w-full max-lg:shadow-2xl sm:max-lg:w-[380px] lg:w-[340px]`}
          data-testid="agent-panel"
        >
          <div className="flex items-start gap-2 border-b border-slate-200 px-3 py-2">
            {/* One tab for the canvas's own agent, and one for each agent on the canvas. */}
            <div className="flex min-w-0 flex-1 flex-wrap gap-1.5" role="tablist" aria-label="Agents">
              <ChatTab
                label={CANVAS_AGENT_NAME}
                active={!activeAgentId}
                busy={canvasAgentBusy}
                onClick={() => setActiveAgentId(null)}
                testId="tab-canvas-agent"
                icon={<SparkleIcon className="h-3 w-3" />}
                color="#8b5cf6"
              />
              {agents.map((agent) => (
                <ChatTab
                  key={agent.id}
                  label={agent.name}
                  active={agent.id === activeAgentId}
                  busy={agent.status !== 'idle'}
                  onClick={() => setActiveAgentId(agent.id)}
                  testId="tab-agent"
                  icon={<RobotIcon className="h-3 w-3" />}
                  color={agent.color}
                />
              ))}
            </div>
            <button
              onClick={() => showChat(false)}
              aria-label="Hide chat"
              aria-expanded
              aria-controls="agent-panel"
              title="Hide chat"
              data-testid="collapse-chat"
              className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-800"
            >
              <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden="true">
                <path d="M8 5l5 5-5 5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          </div>

          {activeAgent ? (
            <>
              <div className="flex items-center justify-between border-b border-slate-200 px-4 py-2.5">
                <div className="leading-tight">
                  <h2 className="text-sm font-semibold" data-testid="chat-title">
                    {activeAgent.name}
                  </h2>
                  <p className="text-xs text-slate-500" data-testid="agent-status">
                    {activeAgent.status === 'idle' ? 'Idle' : `${activeAgent.statusText || 'Working'}…`}
                  </p>
                </div>
                <button
                  onClick={() => dismissAgent(activeAgent)}
                  data-testid="remove-agent"
                  className="rounded-md border border-slate-300 px-2 py-1 text-xs text-slate-600 hover:border-red-300 hover:bg-red-50 hover:text-red-700"
                >
                  Remove
                </button>
              </div>
              <div className="border-b border-slate-200 px-4 py-2">
                <ModelPicker
                  value={activeAgent.model}
                  onChange={(model) => chooseModel(model, activeAgent)}
                  label={`Model for ${activeAgent.name}`}
                />
              </div>
              {activeAgent.goal && (
                // What the agent keeps true as the canvas changes, in its own words.
                <p className="flex items-start gap-1.5 border-b border-violet-100 bg-violet-50 px-4 py-2 text-xs text-violet-900" data-testid="agent-goal">
                  <svg viewBox="0 0 20 20" className="mt-0.5 h-3.5 w-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden="true">
                    <path d="M1.5 10S4.5 4 10 4s8.5 6 8.5 6-3 6-8.5 6-8.5-6-8.5-6z" strokeLinejoin="round" />
                    <circle cx="10" cy="10" r="2.5" />
                  </svg>
                  <span>
                    <span className="font-semibold">Keeping watch: </span>
                    {activeAgent.goal}
                  </span>
                </p>
              )}
              {activeAgent.notes && (
                // What the agent has noted about its own state, in its own words.
                <p className="border-b border-slate-200 bg-slate-50 px-4 py-2 text-xs text-slate-600" data-testid="agent-notes">
                  <span className="font-semibold text-slate-700">Its notes: </span>
                  {activeAgent.notes}
                </p>
              )}
              <AgentChat
                key={activeAgent.id}
                canvasId={canvasId}
                agent={activeAgent}
                identity={identity}
                firstPrompt={firstPrompts[activeAgent.id]}
                target={target}
                selectedCount={selectedIds.length}
                onError={setNotice}
              />
            </>
          ) : (
            <>
              <div className="border-b border-slate-200 px-4 py-2.5 leading-tight">
                <h2 className="text-sm font-semibold" data-testid="chat-title">
                  {CANVAS_AGENT_NAME}
                </h2>
                <p className="text-xs text-slate-500" data-testid="agent-status">
                  {canvasAgentBusy ? 'Working…' : 'Idle'}
                </p>
              </div>
              <div className="border-b border-slate-200 px-4 py-2">
                <ModelPicker
                  value={canvas.canvasAgentModel}
                  onChange={(model) => chooseModel(model)}
                  label={`Model for ${CANVAS_AGENT_NAME}`}
                />
              </div>
              <AgentPanel
                turns={canvasFeed.turns}
                emptyHint="Ask the canvas agent about the canvas here. To put an agent on the canvas itself, choose Ask AI in the toolbar and click where it should stand. Everyone sees the requests, the replies and the edits as they happen."
                placeholder="Ask about the canvas…"
                starters={STARTERS}
                selectedCount={selectedIds.length}
                onAsk={askCanvasAgent}
              />
            </>
          )}
        </aside>
      </div>
    </div>
  );
}

const CHAT_OPEN_KEY = 'canvas.chatOpen';

/** The agent whose chat to open, when the page was opened from one of its notifications. */
function agentFromUrl(): string | null {
  const agentId = new URLSearchParams(window.location.search).get('agent');
  return isValidAgentId(agentId) ? agentId : null;
}

const NOTIFY_LABEL: Record<Exclude<PushState, 'unsupported'>, string> = {
  off: 'Turn on notifications: agents can then tell you what happened after you leave the canvas',
  on: 'Notifications are on: agents can reach you after you leave the canvas. Press to turn them off',
  working: 'Notifications…',
  blocked: 'Notifications are blocked for this site in your browser settings',
};

/** Turns push notifications from agents on and off for the person using this tab. */
function NotifyButton({ state, onClick }: { state: Exclude<PushState, 'unsupported'>; onClick(): void }) {
  return (
    <button
      onClick={onClick}
      disabled={state === 'working' || state === 'blocked'}
      aria-pressed={state === 'on'}
      aria-label={NOTIFY_LABEL[state]}
      title={NOTIFY_LABEL[state]}
      data-testid="notify-toggle"
      data-state={state}
      className={`relative grid h-9 w-9 shrink-0 place-items-center rounded-md transition disabled:opacity-50 ${
        state === 'on' ? 'bg-violet-50 text-violet-700 hover:bg-violet-100' : 'text-slate-600 hover:bg-slate-100'
      }`}
    >
      <svg viewBox="0 0 20 20" className="h-5 w-5" fill={state === 'on' ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth={1.6} aria-hidden="true">
        <path d="M10 3a4.5 4.5 0 00-4.5 4.5c0 3.5-1.5 4.5-1.5 5.5h12c0-1-1.5-2-1.5-5.5A4.5 4.5 0 0010 3z" strokeLinejoin="round" />
        <path d="M8.5 15.5a1.5 1.5 0 003 0" strokeLinecap="round" fill="none" />
        {(state === 'off' || state === 'blocked') && <path d="M3.5 3.5l13 13" strokeLinecap="round" />}
      </svg>
    </button>
  );
}

/** Open beside the canvas unless it was collapsed. Closed where it would cover the canvas. */
function readChatOpen(): boolean {
  if (!matchesQuery(WIDE_QUERY)) return false;
  try {
    return localStorage.getItem(CHAT_OPEN_KEY) !== '0';
  } catch {
    return true;
  }
}

function ChatIcon() {
  return (
    <svg viewBox="0 0 20 20" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth={1.6} aria-hidden="true">
      <path d="M3.5 5.5a2 2 0 012-2h9a2 2 0 012 2v6a2 2 0 01-2 2H9l-3.5 3v-3a2 2 0 01-2-2v-6z" strokeLinejoin="round" />
    </svg>
  );
}

interface TabProps {
  label: string;
  active: boolean;
  busy: boolean;
  onClick(): void;
  testId: string;
  icon: React.ReactNode;
  color: string;
}

function ChatTab({ label, active, busy, onClick, testId, icon, color }: TabProps) {
  return (
    <button
      role="tab"
      aria-selected={active}
      onClick={onClick}
      data-testid={testId}
      data-name={label}
      className={`flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition ${
        active ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-200 text-slate-600 hover:bg-slate-50'
      }`}
    >
      <span className="grid h-4 w-4 place-items-center rounded-full text-white" style={{ backgroundColor: color }}>
        {icon}
      </span>
      {label}
      {busy && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" aria-label="working" />}
    </button>
  );
}
