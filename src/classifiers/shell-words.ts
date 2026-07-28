export type StaticShellWords = { words: string[]; safe: boolean; commented: boolean };

const UNSAFE_UNQUOTED = new Set(["$", "`", "*", "?", "[", "{", "}"]);

export function scanStaticShellWords(command: string): StaticShellWords {
  const words: string[] = [];
  let word = "";
  let started = false;
  let quote: "single" | "double" | "ansi" | null = null;
  let commented = false;

  const unsafe = (): StaticShellWords => {
    if (started) words.push(word);
    return { words, safe: false, commented };
  };
  const finishWord = (): void => {
    if (!started) return;
    words.push(word);
    word = "";
    started = false;
  };

  for (let i = 0; i < command.length; i += 1) {
    const current = command[i]!;
    const next = command[i + 1];
    if (current === "\0" || current === "\n" || current === "\r") return unsafe();

    if (quote === "single") {
      if (current === "'") quote = null;
      else word += current;
      continue;
    }
    if (quote === "ansi") {
      if (current === "'") quote = null;
      else if (current === "\\") return unsafe();
      else word += current;
      continue;
    }
    if (quote === "double") {
      if (current === "\"") {
        quote = null;
        continue;
      }
      if (current === "$" || current === "`") return unsafe();
      if (current === "\\") {
        if (next === undefined || next === "\n" || next === "\r") return unsafe();
        if (next === "$" || next === "`" || next === "\"" || next === "\\") {
          word += next;
          i += 1;
        } else {
          word += current;
        }
        continue;
      }
      word += current;
      continue;
    }

    if (current === " " || current === "\t" || current === "\v" || current === "\f") {
      finishWord();
      continue;
    }
    if (current === "#" && !started) {
      commented = true;
      break;
    }
    if (current === "'") {
      quote = "single";
      started = true;
      continue;
    }
    if (current === "\"") {
      quote = "double";
      started = true;
      continue;
    }
    if (current === "$" && (next === "'" || next === "\"")) {
      quote = next === "'" ? "ansi" : "double";
      started = true;
      i += 1;
      continue;
    }
    if (UNSAFE_UNQUOTED.has(current)) return unsafe();
    if (current === "\\") {
      if (next === undefined || next === "\n" || next === "\r") return unsafe();
      word += next;
      started = true;
      i += 1;
      continue;
    }
    if (current === ";" || current === "&" || current === "|" || current === "<" || current === ">" || current === "(" || current === ")") {
      return unsafe();
    }
    word += current;
    started = true;
  }

  if (quote !== null) return unsafe();
  finishWord();
  return { words, safe: true, commented };
}
