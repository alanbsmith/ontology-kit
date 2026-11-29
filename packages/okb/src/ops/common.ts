/** Shared by the ops modules. */

/** A teaching tip: advice about what to do next, shown dimmed. It carries its own `kind`, so rendering never guesses from the text. */
export interface Tip {
  kind: "tip";
  text: string;
}

/** One line about what an operation did: a plain string (a result or a warning) or a {@link Tip}. */
export type Note = string | Tip;

/** What an operation tells the user, including gentle warnings and tips, so beginners learn as they go. */
export type Notes = Note[];

export const tip = (text: string): Tip => ({ kind: "tip", text });

/** The text of a note, for tests and plain output. */
export const noteText = (n: Note): string => (typeof n === "string" ? n : n.text);

export { an } from "../naming.ts";

/** Command-line list values: repeated flags and/or comma-separated ("a,b" "c" -> [a, b, c]). */
export const splitList = (s: string | string[] | undefined) =>
  (Array.isArray(s) ? s : s ? [s] : []).flatMap((x) => x.split(",")).map((x) => x.trim()).filter(Boolean);
