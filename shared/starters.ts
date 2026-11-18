/**
 * Ready-made requests for the canvas's own agent: each one sets the canvas up for something, such
 * as a game, a puzzle or a gallery. They are sent as they are, as an ordinary request, and nothing
 * else in the app knows about them. So each has to fit in one prompt.
 */

export interface Starter {
  id: string;
  /** What the button says. */
  label: string;
  /** What is sent to the canvas agent. */
  prompt: string;
}

/** Said in every starter: where to build, and that the pieces are for people and agents to move. */
const GROUND_RULES =
  'Leave what is already on the canvas alone, and build in the largest free area. Make every piece its own shape, so that people and agents can move the pieces to play. Finish by saying in one sentence how to start.';

/** Said in every starter that is not a game: where to build, and that the parts are for people and agents to move. */
const SETUP_RULES =
  'Leave what is already on the canvas alone, and build in the largest free area. Make every part its own shape, so that people and agents can move the parts. Finish by saying in one sentence what the canvas is ready for.';

export const STARTERS: readonly Starter[] = [
  {
    id: 'noughts-and-crosses',
    label: 'Noughts and crosses',
    prompt: [
      'Set the canvas up for a game of noughts and crosses.',
      'Draw the board with four dark lines: a 3 by 3 grid of cells 120 units square.',
      'Make the pieces with text shapes 90 units high: five red "X" in a column to the left of the board and four blue "O" in a column to the right, ready to be moved into the cells. Leave every cell empty.',
      'Put the title "Noughts and crosses" above the board, and "X plays first" below it.',
      GROUND_RULES,
    ].join(' '),
  },
  {
    id: 'draughts',
    label: 'Draughts',
    prompt: [
      'Set the canvas up for a game of draughts.',
      'Draw an 8 by 8 board of squares 80 units across: one large light rectangle for the whole board, then the 32 dark squares on top of it, so that the bottom-left square is dark.',
      'Put the pieces at their starting places as ellipses 60 units across, centred on the dark squares: 12 white pieces on the three rows at the bottom and 12 red pieces on the three rows at the top.',
      'Write "Draughts" beside the board, and "White moves first" below that.',
      GROUND_RULES,
    ].join(' '),
  },
  {
    id: 'chess',
    label: 'Chess',
    prompt: [
      'Set the canvas up for a game of chess.',
      'Draw an 8 by 8 board of squares 80 units across: one large rectangle in #c9a66b for the whole board, then the 32 dark squares in #8b5a2b on top of it, so that the bottom-right square is light.',
      'Put all 32 pieces at their starting places as text shapes 70 units high, one solid chess character each, centred on its square. Both sides use the same characters: ♟ for the pawns, and ♜♞♝♛♚♝♞♜ from left to right for the back row. White is #ffffff, on the two rows at the bottom. Black is #0f172a, on the two rows at the top.',
      'Write "Chess" beside the board, and "White moves first" below that.',
      GROUND_RULES,
    ].join(' '),
  },
  {
    id: 'hangman',
    label: 'Hangman',
    prompt: [
      'Set the canvas up for a game of hangman.',
      'Draw an empty gallows with dark lines on the left: a base, a tall post, a beam across the top and a short rope. Do not draw any part of the figure.',
      'To the right of it, draw six short lines in a row as blanks for a six-letter word, with room above each for a letter 70 units high.',
      'Below the blanks, write the alphabet as 26 separate text shapes 40 units high, one capital letter each, in two rows of 13, to be crossed off as they are guessed.',
      'Write "Hangman" at the top, and "Wrong guesses: 0 of 6" under the gallows.',
      'Do not choose the word: whoever hosts the game chooses it and keeps it secret.',
      GROUND_RULES,
    ].join(' '),
  },
  {
    id: 'art-gallery',
    label: 'Art gallery',
    prompt: [
      'Set the canvas up as an art gallery with empty frames, ready for pictures to be drawn in them.',
      'Hang four frames in a row across the middle of the canvas, evenly spaced. For each, draw a dark brown rectangle 230 units wide and 270 high, with a white rectangle 20 units smaller on every side on top of it as the empty canvas. Draw nothing inside the frames.',
      'Under each frame, put a label for someone to write on: a sticky note as wide as the frame and 80 units high, in a pale colour, with no text on it.',
      'Write "Gallery" as a title at the top of the canvas, and beside it in smaller text "Write on a label what should be drawn in the frame above it."',
      SETUP_RULES,
    ].join(' '),
  },
  {
    id: 'towers-of-hanoi',
    label: 'Towers of Hanoi',
    prompt: [
      'Set the canvas up for the Towers of Hanoi.',
      'Draw a base as a long dark rectangle 900 units wide and 20 high, low on the canvas. Stand three pegs on it, evenly spaced, as dark rectangles 16 units wide and 300 high, and label them "A", "B" and "C" below the base.',
      'Stack five discs on peg A, centred on it, as rectangles 36 units high in five different colours: the widest, 240 units, sits on the base, and each one above is 40 units narrower, up to the narrowest, 80 units, on top. Bring the discs in front of the pegs.',
      'Write "Towers of Hanoi" at the top, and below it "Move the whole stack to peg C. Move one disc at a time, and never put a disc on a smaller one."',
      SETUP_RULES,
    ].join(' '),
  },
  {
    id: 'sort-by-colour',
    label: 'Sort by colour',
    prompt: [
      'Set the canvas up for sorting shapes by colour.',
      'Along the bottom of the canvas, draw four areas side by side as rectangles 260 units wide and 240 high, each a pale tint of one colour: red, blue, green and yellow. Above each, write the name of its colour as a text shape 32 units high.',
      'In the top half of the canvas, scatter sixteen small shapes about 60 units across: four each in strong red, blue, green and yellow, as a mix of rectangles, ellipses and triangles. Put them in no order, with the colours and kinds well mixed, and do not let them overlap.',
      'Write "Sort by colour" at the top, and beside it in smaller text "Move each shape into the area of its colour."',
      SETUP_RULES,
    ].join(' '),
  },
];
