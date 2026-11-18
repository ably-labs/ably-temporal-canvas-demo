# Shared canvas with Ably and Temporal

A small collaborative canvas. People add, move and recolour shapes together, and anyone can point at
a shape or an empty spot and ask an AI agent to change the canvas. The agent edits the same live
state that people do, and its reply streams to everyone on the canvas.

## Using the canvas

The toolbar above the canvas picks a tool, as in tldraw or Excalidraw. Each tool has a shortcut key.

| Tool | Key | What it does |
| --- | --- | --- |
| Select | `V` | Click a shape to select it, drag to move it, and drag a corner handle to resize it (hold `Shift` to keep its proportions). Double-click text or a sticky note to edit its words. |
| Rectangle, Ellipse, Triangle, Sticky note | `R`, `O`, `G`, `N` | Click to place a shape of the default size, or drag to draw one. The tool then returns to Select with the new shape selected. A new note is ready to type into. |
| Line | `L` | Drag from one end to the other. Hold `Shift` to snap to 45° steps. A selected line has a handle on each end: drag one to move that end. |
| Text | `T` | Click to place text and type. `Enter` finishes. Text is one line with no background, and resizing it scales the font. Text left empty is removed. |
| Colour | | Sets the colour of the selected shape or text, and of the next one you add. |
| Delete | `Delete` | Removes the selected shape. |
| Ask AI | `A` | Click a shape or an empty spot to open a prompt for the agent about it, with suggested prompts. The tool stays active for the next request. |

`Esc` closes the prompt, then returns to Select, then clears the selection. The box under the agent
feed asks about the whole canvas.

## What uses what

| Feature | Built with |
| --- | --- |
| Shapes, positions, background | [Ably LiveObjects](https://ably.com/docs/liveobjects) on the canvas channel. One `LiveMap` per shape, one key per property. |
| Avatar stack and live cursors | [Ably Spaces](https://ably.com/docs/spaces). The agent enters the space while it works, so it has an avatar and a cursor too. |
| Agent orchestration | One long-lived [Temporal](https://temporal.io) workflow per canvas. Prompts arrive as signals and run one at a time. |
| Agent edits to the canvas | The [Ably Temporal plugin](https://ably.com/docs/pub-sub/temporal). The workflow calls `channel.object.publish()` and each call runs as an idempotent activity. |
| Conversation history | The canvas's workflow stores each turn and the serial of the last persisted message. Browsers load it, then [rewind the channel](https://ably.com/docs/ai-transport/conversation/history) to that serial for live content. |
| Streamed agent text | [Ably AI Transport](https://ably.com/docs/ai-transport) with the Vercel adaptor, published from an activity through the [realtime channel pool](https://ably.com/docs/pub-sub/channel-pool). |
| Model calls | [Vercel AI SDK](https://ai-sdk.dev) `streamText`, through the Vercel AI Gateway. |
| Web app | React, Vite, Tailwind. API functions in `api/` run on Vercel. |

## How a prompt flows

```
browser ──POST /api/prompt──▶ Vercel function ──signalWithStart──▶ Temporal: canvasWorkflow (one per canvas)
   ▲                                                                   │
   │                                                                   │ 1. streamStep activity: streamText ─▶ AI Transport adaptor ─▶ channel pool
   │   Ably channel  ai:canvas-<id>                                    │ 2. workflow: plan each tool call, then
   └── LiveObjects state + AI Transport stream + status messages ◀─────┤    channel.object.publish() via the Temporal plugin
       Ably space    ai:canvas-<id>  (members, cursors)          ◀─────┘ 3. tool results go back to the model, repeat until it answers
```

1. The browser posts the prompt, with what the user clicked, to `/api/prompt`. The function signals
   the canvas's workflow, and starts it if it is not running. The workflow id is `canvas-<id>` and
   the channel name comes from `CHANNEL_NAMESPACE`, for example `ai:{workflowId}`.
2. The workflow reads the canvas with `channel.object.get()` through the plugin, then runs the agent
   loop. Each model step is the `streamStep` activity: it calls `streamText` and pipes the result to
   the channel with `vercelAdaptor(pool.get(channelName))`, so the text reaches every browser as it is
   generated. The model's tools have no `execute`, so the step ends when the model calls them.
3. The workflow turns each tool call into LiveObjects operations (`shared/agent-actions.ts`, pure and
   unit tested) and publishes them with the plugin's `channel.object.publish()`. The plugin gives each
   operation a deterministic id, so a retried activity is not applied twice. New shapes are created
   with `mapCreateWithObjectId`, which Ably can deduplicate, unlike a plain `mapCreate`.
4. After each tool call the workflow publishes a `canvas.action` message through the plugin, and the
   feed shows it. Tool results go back to the model for the next step.
5. Every browser renders the canvas from LiveObjects, so the agent's edits appear the same way a
   collaborator's do.

If a model step fails, Temporal retries the activity. Every message carries `requestId`, `step`,
`activityId` and `attempt` headers, and the retry reuses the message id, so clients replace the
failed attempt's partial text with the retry's.

## What the model is told about the canvas

The system prompt holds instructions only. The canvas state goes into the conversation, in order:

1. With the request: the canvas as it is before the agent does anything.
2. In each tool result: the shape as it is after that change.
3. After the tool results: the canvas again, read fresh from LiveObjects so it includes other
   people's edits, and labelled as already including the agent's own changes.

The canvas must not go in the system prompt. A model reads the system prompt as how things stood
before the conversation. When it showed the canvas after the agent's own tool calls, the agent took
its edits for the starting point: it doubled a shape's size again, and reported a drawing it had
just made as already there.

## Where the conversation lives

The canvas's workflow is the store for its conversation, in place of a database. This follows AI
Transport's [history model](https://ably.com/docs/ai-transport/conversation/history#how-it-works).

- **The workflow** keeps each turn (who asked, the prompt, the reply of each finished model step,
  the actions and the status) and one channel serial: the serial of the last message those turns
  account for. It moves the serial forward after the prompt is published, after each model step
  finishes streaming, and after each status message.
- **The browser** calls `GET /api/conversation`, which runs the workflow's `conversation` query. It
  shows the stored turns, then gets the channel with `rewind` set to the stored serial and
  subscribes. Ably delivers every message after the serial as the channel attaches, then live
  messages, in order. Only that live content comes from Ably.
- **A reply that is still streaming** when the page loads is not in the store yet. The stored serial
  is from before that step began, so the rewind delivers the step from its start and the browser
  carries on from there.
- **A canvas nobody has prompted** has no workflow and no serial, so the browser subscribes without a
  rewind and receives live messages only.

Applying a channel message to the feed is idempotent (`src/lib/feed.ts`). A turn can be stored a
moment before its serial moves, and Ably can deliver the message at the rewind serial itself again,
so the browser may see a message the stored turns already account for.

The workflow keeps the last 50 turns, carries them across continue-as-new, and no longer completes
when it is idle, because completing would drop the conversation. The model is shown the last 6 turns.

## Run it locally

Prerequisites: Node.js 22 or later, pnpm, and the [Temporal CLI](https://docs.temporal.io/cli).

```bash
cp .env.local.example .env.local   # then fill in the keys
pnpm install
pnpm dev
```

`pnpm dev` starts the Temporal dev server, the worker and the web app. Open
<http://localhost:5173> in two windows to see collaboration.
The Temporal UI is at <http://localhost:8233>: each Ably call the workflow makes is an activity there.

### Choosing the canvas

A canvas has a name, and its workflow and channel are derived from the name:

| Canvas name | Workflow id | Channel (with `CHANNEL_NAMESPACE=ai:{workflowId}`) |
| --- | --- | --- |
| `main` | `canvas-main` | `ai:canvas-main` |
| `Team Board` | `canvas-team-board` | `ai:canvas-team-board` |

The name comes from the first of these that is set:

1. The `canvas` query parameter: <http://localhost:5173/?canvas=team-board>.
2. The `CANVAS_NAME` environment variable, read when the web app starts or builds.
3. `main`.

Names are lower-cased, and anything other than letters and digits becomes a hyphen.

`.env.local`:

| Variable | Purpose |
| --- | --- |
| `ABLY_API_KEY` | Ably API key. The worker and the token endpoint use it. The browser only gets tokens. |
| `AI_GATEWAY_API_KEY` | Vercel AI Gateway key, for the model. |
| `CHANNEL_NAMESPACE` | Channel name template containing `{workflowId}`. Its namespace needs the **Message annotations, updates, deletes, and appends** channel rule, which AI Transport requires. |
| `CANVAS_NAME` | Optional. The canvas to open when the URL names none. Defaults to `main`. |
| `AGENT_MODEL` | Optional. Defaults to `anthropic/claude-sonnet-4.5`. |
| `TEMPORAL_ADDRESS`, `TEMPORAL_NAMESPACE`, `TEMPORAL_API_KEY` | Optional. Unset means the local dev server. |

## Tests

```bash
pnpm test              # unit tests: canvas model, tool-call planning, prompts, validation
pnpm test:integration  # real Temporal test server + real worker + real Ably, scripted model
pnpm test:live         # the same path with the real model
pnpm typecheck
```

The integration tests need `ABLY_API_KEY` in `.env.local` and skip without it. They start a worker,
send a prompt to a new canvas, and check the LiveObjects state, the AI Transport stream a client
decodes, the status messages, the agent's Spaces membership, and what happens when a model step
fails and Temporal retries it. They also check the stored conversation: a second client that loads
it mid-turn and rewinds to its serial ends up with the same turn as a client that was there throughout.

## Deploy

Vercel hosts the web app and the functions in `api/`. It cannot host the Temporal worker, which is a
long-running process.

1. Create a Temporal Cloud namespace and an API key.
2. Deploy to Vercel with `ABLY_API_KEY`, `CHANNEL_NAMESPACE`, `TEMPORAL_ADDRESS`, `TEMPORAL_NAMESPACE`
   and `TEMPORAL_API_KEY` set, and `CANVAS_NAME` if you want a default canvas other than `main`.
   `CHANNEL_NAMESPACE` and `CANVAS_NAME` are also read at build time.
3. Run the worker anywhere that keeps a process alive, with the same variables plus
   `AI_GATEWAY_API_KEY`: `docker build -f Dockerfile.worker -t canvas-worker .`

## Layout

```
api/        Vercel functions: token signing, prompt -> workflow signal, conversation <- workflow query
dev/        Vite plugin that serves api/ during local development
server/     Environment helpers for the worker and the functions
shared/     Canvas model, tool-call planning, prompts, naming. Pure, used by browser, workflow and tests
src/        React app
worker/     Temporal worker: workflow, activities, model tools, agent presence
tests/      Unit and integration tests
```

## Limits of this demo

- There is no login. The browser picks its own client id, and the token endpoint grants it every
  canvas. Authenticate the token and prompt endpoints before you use this for anything real.
- The conversation lives in workflow state, which lasts as long as the Temporal namespace keeps the
  workflow. Terminating a canvas's workflow drops its conversation, and a workflow started before
  this storage was added cannot answer the `conversation` query: terminate it and prompt again.
- LiveObjects is the only copy of a canvas. It expires after the channel's object retention period
  with no update. A real app keeps a durable copy in its own database.
- The agent's Spaces membership belongs to a worker's realtime connection, and Temporal can run each
  activity of a turn on a different worker. Each worker therefore enters the space when it works on
  a canvas and leaves by itself 15 seconds after its last activity there. With several workers the
  agent's avatar can stay for up to 15 seconds after a turn ends.
