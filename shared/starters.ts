/**
 * Ready-made requests for the canvas's own agent: each one sets the canvas up for a game or a
 * puzzle. They are sent as they are, as an ordinary request, so each has to fit in one prompt.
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
    id: 'sliding-puzzle',
    label: 'Sliding puzzle',
    prompt: [
      'Set the canvas up with a sliding number puzzle.',
      'Draw a dark square frame 380 units across. Inside it, lay out a 3 by 3 grid of tiles 110 units square with gaps of 10 units, as sticky notes that each show one number.',
      'Place the tiles in this order, row by row from the top left, with the middle cell left empty: 8, 1, 3 on the first row, 4, the gap, 2 on the second, and 7, 6, 5 on the third.',
      'Beside the frame, write "Sliding puzzle", and below that "Slide a tile into the gap. Finish with 1 to 8 in order and the gap last."',
      GROUND_RULES,
    ].join(' '),
  },
  {
    id: 'maze',
    label: 'Maze',
    prompt: [
      'Draw a maze on the canvas for someone to solve.',
      'Plan it first on a grid 10 cells wide and 7 cells high, with cells 80 units square: choose one winding route from the top-left cell to the bottom-right cell, and several dead ends that branch off it.',
      'Then draw the walls as dark lines along the edges of the cells: the whole outer border, and every inner wall that the route and the dead ends do not pass through. Check that the route is open from end to end and that it is the only way through.',
      'Mark the first cell with a small green ellipse and the text "Start", and the last cell with a small red ellipse and the text "Finish".',
      'Write "Maze" above it.',
      'Leave what is already on the canvas alone, and build in the largest free area. Finish by saying in one sentence how to play.',
    ].join(' '),
  },
];
