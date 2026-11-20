# Shared canvas with Ably and Temporal

A small collaborative canvas. People add, move and recolour shapes together, and AI agents work on
the canvas beside them. An agent is a small character on the canvas: it walks to what it is changing,
shows what it is doing under its name, and has its own chat. Agents edit the same live state that
people do, and their replies stream to everyone on the canvas.

## Using the canvas

The canvas first asks for your name, which is what other people and the agents see you by. There is
no password. The tab keeps who you are over a reload. A new tab asks again, with your last name
filled in: the same name makes you the same person, and another name makes you someone else, which
is how to try collaboration in one browser. A link from a notification does not ask.

The toolbar above the canvas picks a tool, as in tldraw or Excalidraw. Each tool has a shortcut key.

| Tool | Key | What it does |
| --- | --- | --- |
| Select | `V` | Click a shape to select it, drag to move it, and drag a corner handle to resize it (hold `Shift` to keep its proportions). `Shift`-click adds shapes to the selection, and dragging over the empty canvas selects everything the rectangle touches. Selected shapes move, recolour and delete together. Double-click text or a sticky note to edit its words. |
| Rectangle, Ellipse, Triangle, Sticky note | `R`, `O`, `G`, `N` | Click to place a shape of the default size, or drag to draw one. The tool then returns to Select with the new shape selected. A new note is ready to type into. |
| Line | `L` | Drag from one end to the other. Hold `Shift` to snap to 45° steps. A selected line has a handle on each end: drag one to move that end. |
| Text | `T` | Click to place text and type. `Enter` finishes. Text is one line with no background, and resizing it scales the font. Text left empty is removed. |
| Colour | | Sets the colour of the selected shape or text, and of the next one you add. |
| Delete | `Delete` | Removes the selected shape. |
| Ask AI | `A` | Click where a new agent should stand, give it a name and tell it its job. The form suggests three agents that suit what is on the canvas: pick one to fill in its name and job. The job becomes the first message of your chat with it. |

`Esc` closes a popover, then returns to Select, then clears the selection.

### Agents

- **Agents on the canvas** are added with the Ask AI tool. Each is a sprite that walks to the shape it
  is working on, with its status underneath ("Thinking", "Recolouring the rectangle"). Click a sprite
  to open its chat in the panel, or drag it to move it. Several agents work at the same time. The
  Remove button in an agent's chat takes it off the canvas.
- **The Canvas Agent sets the canvas up.** Its chat has buttons that send a ready-made request:
  noughts and crosses, draughts, chess, hangman, an art gallery of empty frames with labels to write on, the Towers of
  Hanoi, and shapes to sort by colour. Each asks for every part as its own shape, so people and agents
  can move the parts. A button only sends its request, which is in `shared/starters.ts`.
- **The form that adds an agent suggests agents for the canvas as it is.** On a noughts and crosses
  board it offers, for example, an opponent that plays O, a referee and a coach. On an empty canvas it
  offers things to start. If no suggestion arrives, it offers three fixed jobs.
- **An agent studies the canvas before it starts.** When you add an agent, it first works out what
  the shapes already on the canvas form, and which parts of its job are already there. Ask one to play
  tic-tac-toe on a board you have drawn, and it uses your board. Its sprite shows "Studying the
  canvas" while it looks.
- **Agents keep their job true without being asked.** An agent restates its job as a standing goal,
  shown at the top of its chat as "Keeping watch". "Order all shapes along the bottom from smallest
  to largest" becomes "every shape sits in one row along the bottom, smallest to largest", so a shape
  you add later is put in its place in the row. It looks at every change, and stays quiet when the
  canvas still meets the goal. When it acts, its chat shows what it noticed. A job that is done once
  and for all, such as "draw a house", is not watched. Tell an agent to stop watching, or give it a
  new rule, and it works out its goal again.
- **The Canvas Agent** has no sprite. Its chat is the first tab of the panel, for questions and
  requests about the canvas as a whole.
- **Agents keep notes.** An agent notes what the canvas does not show: which pieces are its own, what
  it has done, what it is waiting for. The notes are shown at the top of its chat, and it reads them
  every time it looks at the canvas again.
- **Agents notify people who have left.** Press the bell in the header to turn notifications on for
  yourself. Every agent you have asked for something then sends you a push notification at the end
  of each of its turns while you are away from the canvas, with its closing words. You do not have
  to ask it to. The bell is the only switch: an agent goes by how it stands when its turn ends, so
  turning it off stops the notifications, and turning it on starts them, at once. Pressing the
  notification opens the canvas on that agent's chat, as you. The bell is yours and not the
  browser's: someone else who uses the same browser under another name has their own. A browser is
  not notified while anyone is on the canvas in it.
- **Agents answer each other.** An agent hears about every change to the shapes, whoever made it, so
  two agents can play a game against each other or pass work between them, for as long as it takes.
  Nothing stops two agents from undoing each other for ever: remove one if that happens.
- **Each agent has its own model.** Pick it when you add an agent, or change it at the top of an
  agent's chat, the Canvas Agent's included. The choice applies from the agent's next model call.
  The models are Anthropic's, listed in `shared/models.ts`.
- **A message refers to the selected shapes.** With shapes selected, the chat box says so, and the
  agent is told which shapes you mean.

## What uses what

| Feature | Built with |
| --- | --- |
| Shapes, positions, background | [Ably LiveObjects](https://ably.com/docs/liveobjects) on the canvas channel. One `LiveMap` per shape, one key per property. |
| Agents on the canvas | LiveObjects too: each agent is an object on the canvas channel with its name, position and status. Its workflow updates it through the Temporal plugin, so the sprite persists and everyone sees it move. |
| Avatar stack and live cursors | [Ably Spaces](https://ably.com/docs/spaces) for people. The avatar stack also lists the agents, from LiveObjects. |
| Agent orchestration | One long-lived [Temporal](https://temporal.io) workflow per canvas, which is the Canvas Agent, and one child workflow per agent on the canvas. Prompts arrive as signals and each workflow runs them one at a time. |
| Agent edits to the canvas | The [Ably Temporal plugin](https://ably.com/docs/pub-sub/temporal). The workflow calls `channel.object.publish()` and each call runs as an idempotent activity. |
| Conversation history | The canvas's workflow stores each turn and the serial of the last persisted message. Browsers load it, then [rewind the channel](https://ably.com/docs/ai-transport/conversation/history) to that serial for live content. |
| Streamed agent text | [Ably AI Transport](https://ably.com/docs/ai-transport) with the Vercel adaptor, published from an activity through the [realtime channel pool](https://ably.com/docs/pub-sub/channel-pool). |
| Notifications from agents | [Ably push notifications](https://ably.com/docs/push). The browser registers itself as a device with `push.activate()` and a service worker. The workflow reads the Spaces presence set and calls `push.admin.publish()`, both through the Temporal plugin. |
| Model calls | [Vercel AI SDK](https://ai-sdk.dev) `streamText`, through the Vercel AI Gateway. |
| Web app | React, Vite, Tailwind. API functions in `api/` run on Vercel. |

## Workflows and channels

```
canvasWorkflow   canvas-<canvas>            channel ai:canvas-<canvas>
  │                the Canvas Agent           LiveObjects: shapes and agent sprites
  │                                           messages:    the Canvas Agent's chat
  ├─ agentWorkflow agent-<canvas>-<agent>   channel ai:agent-<canvas>-<agent>
  │                an agent on the canvas     messages:    that agent's chat
  └─ agentWorkflow …
```

- **Adding an agent**: the browser creates the sprite in LiveObjects and calls `POST /api/agents`,
  which signals the canvas's workflow. The workflow starts the agent as a child workflow, with the job
  as its first prompt.
- **Suggesting agents**: the browser calls `POST /api/suggestions` as soon as the Ask AI tool is
  chosen, so the suggestions are usually there before the form opens. While the tool or the form is
  in use, it asks again each time the canvas changes and then stays still for about a second, and
  shows the last suggestions until the new ones arrive. The function runs `suggestAgentsWorkflow` and
  waits for its result. The workflow reads the canvas through the Temporal plugin and asks the
  fastest model for three names and jobs, in one activity on the worker, which takes a few seconds.
- **Chatting with an agent**: `POST /api/prompt` with an `agentId` signals that agent's workflow
  directly. Without one, it signals the canvas's workflow, for the Canvas Agent.
- **Removing an agent**: `DELETE /api/agents` signals the canvas's workflow, which cancels the child
  and removes its sprite.
- Every workflow's channel name comes from its workflow id through `CHANNEL_NAMESPACE`. All agents
  write shapes to the canvas's channel, and each streams its chat to its own.
- Children are started with the `ABANDON` parent close policy, so they keep running when the canvas's
  workflow continues as new. It reaches them by workflow id afterwards.

## How an agent reads the canvas

The model is given the canvas as a list of shapes with coordinates. Handed a job and that list
together, it tends to start from the job ("tic-tac-toe: I need a board") and pass over what the list
shows, four crossing lines for example. So an agent looks first, as a step of its own:

- **When it is added.** Before the first step of its job, an activity asks the model what the shapes
  form together, which things the job needs are already there, what is missing, and what the right
  first move is, which may be to wait. The answer goes back to the model with the job.
- **When the canvas changes.** The check against its standing goal, described below, already makes
  it look. What it found there goes with it into the turn.

The job also says where the agent was put, and that this is not where to work. An agent is put on
an empty spot, and "asked at x, y to play tic-tac-toe" reads as "set up a game at x, y".

## How agents react to the canvas

An agent does not judge whether a change is "relevant" to its instructions. It keeps a goal, watches
the canvas for itself, and checks the canvas against the goal:

1. **The agent works out a standing goal.** After its job, and after each later message, an activity
   asks the model to restate the job as the state of the canvas it is there to bring about, in a
   form that covers shapes added later, and to say whether later changes could make it untrue
   (`watch`). The goal is kept in the workflow and written to the agent's sprite in LiveObjects.
2. **The canvas is watched, once, for all its agents.** A workflow cannot hold a subscription, so the
   canvas's workflow runs a long-lived activity, `watchCanvas`, while there are agents on the canvas.
   It subscribes to the canvas's LiveObjects state on a realtime connection the worker keeps for
   this, and signals the canvas's workflow when the shapes or the background change, whoever changed
   them: a person, an agent, the Canvas Agent or a script. Changes to the agents' sprites do not
   count. The canvas's workflow signals each agent's workflow in turn. So a canvas has one
   subscription, however many agents are on it.
3. **The agent works out what changed.** It waits a moment for a burst of edits to finish, reads the
   canvas through the Temporal plugin, and compares it with the canvas as it last accounted for it
   (`shared/canvas-diff.ts`). Its own changes are already accounted for, so hearing about them comes
   to nothing. An agent that is not watching stops here, and no model is called.
4. **The agent checks the canvas against its goal.** An activity asks the model: does the canvas, as
   it is now, meet the goal? It is given the agent's notes, and what changed. It ends with
   `DECISION: ACT` or `DECISION: IGNORE`. Nothing goes to the chat for this.
5. **Only on `ACT` does the agent take a turn**, the same streamed agent loop as for a message, told
   its goal, its notes, what changed and what it found when it checked. Its chat shows the turn as
   "Acting on a change".

Why a goal: "does this change matter to *order all shapes along the bottom*?" invites the answer
"no, I already did that". "Is every shape in the row?" has an answer that can be checked, and a new
shape outside the row makes it no.

When in doubt the agent leans towards acting. A goal that cannot be worked out falls back to
watching with the job as the goal, and a check with no clear decision counts as `ACT`, because the
turn that follows can still find nothing to do, while a missed change is the agent failing at its job.

### The watching activity

- It has no end of its own. The canvas's workflow starts it when the first agent is put on the
  canvas and cancels it when the last one is removed. A canvas with no agents is not watched.
- Temporal will not schedule an activity with no timeout at all, so its start-to-close timeout is
  ten years, which it never reaches. What matters is its heartbeat: if its worker stops, Temporal
  notices within 30 seconds and starts the activity on another.
- It signals only that something changed. An agent reads the canvas to find out what, so nothing is
  lost while no watch is in place: each time the activity starts it reports a change, and every
  agent looks.
- Every change adds to the history of the canvas's workflow: the signal, and one signal to each
  agent. The workflow continues as new when Temporal suggests it, and starts the watch again.
- Agents can set each other off, and nothing limits that. Two agents with goals that clash will keep
  undoing each other until one is removed.

### An agent's notes

The canvas shows where things are, not what they mean to an agent. Deciding whose turn it is from
the positions of nine pieces, afresh each time, goes wrong. So an agent on the canvas has a
`remember` tool: it saves notes to itself ("I am X. I have played the centre and a corner. I am
waiting for O."), which replace its earlier ones. The workflow keeps them, writes them to the agent's
sprite for people to read, and gives them back with every check and every turn.

### Notifying someone who has left

An agent goes on working after the person who gave it its job has closed the canvas. So an agent on
the canvas has a `notify_person` tool, which takes a name and a short message.

1. **The browser registers for push.** The first person to turn the bell on in a browser makes it
   call `client.push.activate()`. That registers `public/push-worker.js` as a service worker, asks
   for permission, and registers the browser with Ably as a device. The token from `/api/token`
   carries `push-subscribe` for this. The browser keeps its device id, and which of the people who
   use it have the bell on. It stays registered until the last of them turns the bell off.
2. **Each person's bell is kept on the canvas.** While someone's bell is on, the browser keeps its
   device id on the canvas, in LiveObjects under `device_<their client id>`. Turning the bell off
   removes that key, and nobody else's. The key stays after the tab has closed, so an agent can
   find it at any later time. This is the only place an agent looks for whether to notify someone.
   A registered browser also says which device it is in its Spaces profile, for everyone who uses
   it, whatever their own bell says: that tells an agent that someone is at that browser now. The
   agent's workflow remembers who has asked it for something, by client id and name.
3. **The agent is told who has left.** The workflow reads the presence set of the canvas's space
   over REST when a turn begins, and again after each step of it, since a person can leave while the
   agent works. The agent is told who is on the canvas, and which of the people it has worked for
   are not.
4. **The workflow decides whether to send.** When the model calls `notify_person`, the workflow
   reads presence and the canvas again. Nothing is sent, and the model is told why, if the person
   is on the canvas, if their bell is off, or if anyone at all is on the canvas on their device.
   Otherwise it calls `push.admin.publish({ deviceId }, …)`. These calls go through the Temporal
   plugin, so they are activities. The chat shows the outcome as an action.
5. **The workflow makes sure.** At the end of every turn, of every agent, the workflow does the
   same for everyone the turn may concern: the people the agent has worked for, and the people who
   were on the canvas when the turn began. It does not matter who or what began the turn: a turn
   the agent starts by itself, because the canvas changed, is reported as well. The message is the
   agent's closing words, or the error if the turn failed.

   The decision is made for each device. A device is notified when at least one of those people has
   the bell on for it, and nobody is on the canvas on it, with or without a bell. It is notified
   once in a turn, however many people share it: for the person who asked, if they are one of
   them, and otherwise for the one the agent worked for last. A device the model has notified in
   the turn is not told again.
6. **The service worker shows it.** It shows the notification, and on a press opens
   `/?canvas=<id>&agent=<id>&user=<client id>`, which opens that agent's chat. The `user` parameter
   is the client id of the person notified: the new tab takes that identity, with the name and
   colour the browser remembers for it, without asking for a name, and then removes the parameter
   from the address.

A notification is addressed to a device and not to a client id, because this demo has no login: each
tab can be a different person, while a browser has one device registration. With real accounts, give a
person the same client id everywhere and publish to `{ clientId }`, which reaches all their devices.

## Choosing a model

- The models on offer are in `shared/models.ts`, by their ids on the Vercel AI Gateway. They are
  Anthropic models only.
- A choice is sent to the agent's workflow with `POST /api/model`, which signals it. The workflow
  keeps the model id and passes it with every model call, so the worker's activities call the right
  model. The choice is also written to LiveObjects, so everyone on the canvas sees it.
- The worker accepts only ids on the list. Anything else, or no choice, gets the default.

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
   The workflow does not wait for the step to end. The activity signals the workflow with each tool
   call as soon as the model has finished writing it, and the workflow applies it while the rest
   still streams. So the first shape of a long setup is on the canvas while the model is writing
   the second.
4. After each tool call the workflow publishes a `canvas.action` message through the plugin, and the
   feed shows it. Tool results go back to the model for the next step.
5. Every browser renders the canvas from LiveObjects, so the agent's edits appear the same way a
   collaborator's do.

If a model step fails, Temporal retries the activity. Every message carries `requestId`, `step`,
`activityId` and `attempt` headers, and the retry reuses the message id, so clients replace the
failed attempt's partial text with the retry's.

A step that fails after some of its tool calls were applied is not run again, since the model would
make those calls a second time. The workflow goes on from what the step did: it shows the model the
calls and their results, and asks for the next step.

The activity reads the model's stream twice: once for the tool calls, and once to publish to the
channel. Publishing is the slower of the two, because the pipe waits for Ably to acknowledge each
message that opens a stream, so it must not hold the tool calls back. For the same reason the
chunks that carry a tool call's input as it is written are left out, and the whole call is published
once.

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

Each agent's workflow is the store for its conversation, in place of a database: the canvas's
workflow for the Canvas Agent, and each child workflow for its agent. This follows AI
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
- **An agent's chat** is loaded when you open it: its stored conversation with
  `GET /api/conversation?agentId=…`, then its own channel rewound to the stored serial. An agent
  added a moment ago has no stored serial yet, so its channel is replayed from the start instead.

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
<http://localhost:5173> in two windows, under two names, to see collaboration.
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
| `AGENT_MODEL` | Optional. The model an agent uses until someone picks another. It must be an Anthropic model on the AI Gateway. Defaults to `anthropic/claude-sonnet-5.5`. |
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
decodes, the status messages, and what happens when a model step
fails and Temporal retries it. They also check the stored conversation: a second client that loads
it mid-turn and rewinds to its serial ends up with the same turn as a client that was there throughout. Another
test adds an agent to a canvas: it runs as a child workflow, chats on its own channel, moves its
sprite in LiveObjects as it works, and is cancelled and removed again.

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
api/        Vercel functions: token signing, prompts, agents and models -> workflow signals, conversation <- workflow query, suggestions <- a short workflow
dev/        Vite plugin that serves api/ during local development
server/     Environment helpers for the worker and the functions
shared/     Canvas model, tool-call planning, prompts, naming. Pure, used by browser, workflow and tests
public/     The service worker that shows push notifications
src/        React app
worker/     Temporal worker: workflows, activities, model tools, the canvas watcher
tests/      Unit and integration tests
```

## Limits of this demo

- There is no login. A name is all anyone gives, the browser picks its own client id for it, and
  the token endpoint grants it every canvas. Authenticate the token and prompt endpoints before you use this for anything real.
- The conversation lives in workflow state, which lasts as long as the Temporal namespace keeps the
  workflow. Terminating a canvas's workflow drops its conversation.
- Workflow code is changed freely, with no versioning. A workflow started with older code may not
  replay with newer code: terminate it, and the next prompt starts a fresh one.
- LiveObjects is the only copy of a canvas. It expires after the channel's object retention period
  with no update. A real app keeps a durable copy in its own database.
- Ably accepts a notification for a device it does not know, so "Notified" in an agent's chat means
  Ably took the notification, not that the browser showed it. Delivery failures are on Ably's
  `[meta]log:push` channel.
- Notifications reach the browser the bell was pressed in. A second browser of the same person is
  a different person to this demo. Turning the bell off clears it on the canvas that is open. On
  another canvas the key stays until that person opens it again, and an agent there still notifies
  the browser for as long as someone else keeps it registered.
- An agent knows that someone is at a browser only once the browser is registered, which the first
  bell does. Two people at one browser where nobody has ever pressed the bell get no notifications
  anyway.
- Each canvas with agents on it holds one activity open for as long as it has any, and the worker
  one more realtime connection for all of them. If the canvas's workflow is terminated, its agents
  go on answering messages but no longer hear of changes to the canvas.
- Every change to the shapes costs one short model call for each agent on the canvas that is keeping
  watch, to check the canvas against its goal. Each message to an agent costs one more, to work out
  its goal again.
- An agent that keeps a goal undoes edits that break it. Ask it to recolour a shape and then
  recolour the shape yourself, and it may change it back, unless its goal was only about that one
  moment. Tell it to stop watching if that is not what you want.

## Licence

Copyright 2026 Ably Real-time Ltd. Licensed under the [Apache License, Version 2.0](LICENSE).
