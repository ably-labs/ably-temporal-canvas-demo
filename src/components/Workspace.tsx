import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSpace } from '@ably/spaces/react';
import type { AgentActor } from '../../shared/canvas';
import { CANVAS_AGENT_NAME } from '../../shared/config';
import type { PromptInput, PromptTarget, StoredConversation } from '../../shared/protocol';
import { useAgentFeed } from '../hooks/useAgentFeed';
import { useCanvas } from '../hooks/useCanvas';
import { newAgentId, suggestAgentColor } from '../lib/agents';
import { addAgent, removeAgent, reportCanvasChange, sendPrompt, setModel } from '../lib/api';
import type { Identity } from '../lib/identity';
import { AgentChat } from './AgentChat';
import { AgentPanel } from './AgentPanel';
import { AvatarStack, RobotIcon, SparkleIcon } from './AvatarStack';
import { Canvas } from './Canvas';
import { ModelPicker } from './ModelPicker';

/** How long after a person's last edit the canvas's agents are told about it. */
const EDIT_REPORT_DELAY_MS = 1200;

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

  // Agents act on changes to the canvas, but a workflow cannot watch LiveObjects. So this browser
  // tells them about this person's edits: once, a moment after the last one, so that dragging a
  // shape or typing a label is one change, and only when there is an agent to tell.
  const agentCount = useRef(0);
  const reportTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const onEdit = useCallback(() => {
    if (agentCount.current === 0) return;
    clearTimeout(reportTimer.current);
    reportTimer.current = setTimeout(() => void reportCanvasChange(canvasId, identity.name), EDIT_REPORT_DELAY_MS);
  }, [canvasId, identity.name]);
  useEffect(() => () => clearTimeout(reportTimer.current), []);

  const canvas = useCanvas(onEdit);
  agentCount.current = canvas.agents.length;
  const { space } = useSpace();
  const [notice, setNotice] = useState<string | null>(
    loadError ? `Earlier agent activity could not be loaded: ${loadError}` : null,
  );
  /** The agent whose chat is open. Null is the canvas's own agent, which has no sprite. */
  const [activeAgentId, setActiveAgentId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  /** The jobs this browser has just given to new agents, to show in their chats at once. */
  const [firstPrompts, setFirstPrompts] = useState<Record<string, PromptInput>>({});

  // Enter the space, so this user appears in everyone's avatar stack and can share a cursor.
  useEffect(() => {
    if (!space) return;
    space.enter({ name: identity.name, color: identity.color, kind: 'user' }).catch((error) => {
      console.error('[space] enter failed', error);
    });
    return () => {
      space.leave().catch(() => undefined);
    };
  }, [space, identity]);

  const { agents } = canvas;
  const activeAgent = agents.find((agent) => agent.id === activeAgentId);
  // The open chat's agent was removed, here or by someone else: fall back to the canvas's own agent.
  useEffect(() => {
    if (activeAgentId && canvas.ready && !activeAgent && !firstPrompts[activeAgentId]) setActiveAgentId(null);
  }, [activeAgentId, activeAgent, canvas.ready, firstPrompts]);

  const user = useMemo(() => ({ clientId: identity.clientId, name: identity.name }), [identity]);
  const target: PromptTarget = selectedIds.length > 0 ? { type: 'shapes', shapeIds: selectedIds } : { type: 'canvas' };

  const askCanvasAgent = async (text: string) => {
    const prompt: PromptInput = { id: crypto.randomUUID(), text, target, user };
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
      };
      // The job is about where the agent stands, and becomes the first message of its chat.
      const job: PromptInput = { id: crypto.randomUUID(), text: jobText, target: { type: 'point', x: agent.x, y: agent.y }, user };
      canvas.addAgent(agent);
      setFirstPrompts((previous) => ({ ...previous, [agent.id]: job }));
      setActiveAgentId(agent.id);
      try {
        const { id, name, x, y, color, model } = agent;
        await addAgent(canvasId, { id, name, x, y, color, model }, job);
      } catch (error) {
        canvas.removeAgent(agent.id);
        setActiveAgentId(null);
        setNotice(error instanceof Error ? error.message : 'The agent could not be added');
      }
    },
    [agents, canvas, canvasId, user],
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

  return (
    <div className="flex h-full flex-col">
      <header className="flex h-14 shrink-0 items-center justify-between border-b border-slate-200 bg-white px-4">
        <div className="flex items-center gap-3">
          <div className="grid h-8 w-8 place-items-center rounded-lg bg-slate-900 text-sm font-semibold text-white">C</div>
          <div className="leading-tight">
            <h1 className="text-sm font-semibold">Shared canvas</h1>
            <p className="text-xs text-slate-500" data-testid="canvas-id">
              {canvasId} · {canvas.canvas.shapes.length} shape{canvas.canvas.shapes.length === 1 ? '' : 's'}
              {agents.length > 0 && ` · ${agents.length} agent${agents.length === 1 ? '' : 's'}`}
            </p>
          </div>
        </div>
        <AvatarStack selfClientId={identity.clientId} agents={agents} onOpenAgent={setActiveAgentId} />
      </header>

      {(notice || canvas.error) && (
        <div className="flex items-center justify-between bg-red-50 px-4 py-2 text-sm text-red-800" role="alert">
          <span>{notice ?? `Canvas state is unavailable: ${canvas.error}`}</span>
          {notice && (
            <button className="font-medium underline" onClick={() => setNotice(null)}>
              Dismiss
            </button>
          )}
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        <main className="canvas-surround relative min-w-0 flex-1 p-6">
          <Canvas
            api={canvas}
            identity={identity}
            activeAgentId={activeAgentId}
            onOpenAgent={setActiveAgentId}
            onAddAgent={createAgent}
            onSelectionChange={setSelectedIds}
          />
        </main>

        <aside className="flex w-[340px] shrink-0 flex-col border-l border-slate-200 bg-white" data-testid="agent-panel">
          {/* One tab for the canvas's own agent, and one for each agent on the canvas. */}
          <div className="flex flex-wrap gap-1.5 border-b border-slate-200 px-3 py-2" role="tablist" aria-label="Agents">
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
