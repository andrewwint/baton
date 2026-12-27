/** One simple shell command: its words, plus any text fed to it by a heredoc, here-string or pipe. */
export interface ShellCommand {
  words: string[];
  stdin: string;
}

interface Heredoc {
  delimiter: string;
  literal: boolean; // quoted delimiter: the body is not expanded
  stripTabs: boolean;
  readers: ShellCommand[]; // the command it is attached to, and any it is piped on to
}

/**
 * Split a shell script into simple commands. Comments, redirect targets and heredoc bodies are not words,
 * so text a command merely writes to a file is not mistaken for a command. `$(…)`, `<(…)` and backticks
 * are read as commands of their own, wherever the shell would run them.
 */
export function parseShell(text: string): ShellCommand[] {
  const commands: ShellCommand[] = [];
  parseUntil(text, 0, false, commands);
  return commands;
}

// Parses from `pos` to the end, or to the `)` that closes a `$(` when `nested`. Returns where it stopped.
function parseUntil(text: string, pos: number, nested: boolean, out: ShellCommand[]): number {
  let command: ShellCommand = { words: [], stdin: "" };
  let word = "";
  let started = false;
  let quoted = false; // some part of the current word was quoted
  let skipWord = false; // the next word is a redirect target
  let hereString = false; // the next word is the text of a `<<<`
  let inDouble = false;
  let depth = 0;
  let heredocs: Heredoc[] = [];
  let i = pos;

  const endWord = () => {
    if (started) {
      if (hereString) command.stdin += word;
      else if (!skipWord) command.words.push(word);
      hereString = skipWord = false;
    }
    word = "";
    started = quoted = false;
  };
  const endCommand = (piped = false) => {
    endWord();
    hereString = skipWord = false;
    const done = command;
    if (done.words.length || done.stdin) out.push(done);
    const printed = done.words.slice(1).join(" ").replace(/\\n/g, "\n"); // as `echo` or `printf` would
    command = { words: [], stdin: piped ? `${printed}\n${done.stdin}` : "" };
    // A heredoc body is read later, at the end of the line, and flows on through the pipe.
    if (piped) for (const h of heredocs) if (h.readers.includes(done)) h.readers.push(command);
  };

  while (i < text.length) {
    const c = text[i];
    const next = text[i + 1];

    if (c === "\\") {
      if (next === "\n") i += 2;
      else if (next === "\r" && text[i + 2] === "\n") i += 3;
      else {
        // Inside double quotes a backslash is literal unless it escapes something special.
        word += inDouble && !/[$`"\\]/.test(next ?? "") ? c + (next ?? "") : (next ?? "");
        started = quoted = true;
        i += 2;
      }
      continue;
    }
    if (c === "$" && next === "(") {
      started = true;
      word += "$";
      const end = arithmeticEnd(text, i + 1);
      i = end > 0 ? end : parseUntil(text, i + 2, true, out);
      continue;
    }
    if (c === "`") {
      let end = i + 1;
      while (end < text.length && text[end] !== "`") end += text[end] === "\\" ? 2 : 1;
      parseUntil(text.slice(i + 1, end), 0, false, out);
      started = true;
      word += "$";
      i = end + 1;
      continue;
    }
    if (inDouble) {
      if (c === '"') inDouble = false;
      else word += c;
      i++;
      continue;
    }
    if (c === '"') {
      inDouble = started = quoted = true;
      i++;
      continue;
    }
    if (c === "'" || (c === "$" && next === "'")) {
      const ansi = c === "$"; // $'…' allows escaped quotes
      let end = i + (ansi ? 2 : 1);
      const from = end;
      while (end < text.length && text[end] !== "'") end += ansi && text[end] === "\\" ? 2 : 1;
      const value = text.slice(from, end);
      word += ansi ? value.replace(/\\n/g, "\n").replace(/\\(.)/g, "$1") : value;
      started = quoted = true;
      i = end + 1;
      continue;
    }
    if (c === "#" && !started) {
      while (i < text.length && text[i] !== "\n") i++;
      continue;
    }
    if (c === "<" || c === ">" || (c === "&" && next === ">")) {
      if (started && !quoted && /^\d+$/.test(word)) {
        word = ""; // a file descriptor, as in `2>`
        started = false;
      }
      endWord();
      if (c === "<" && next === "<" && text[i + 2] === "<") {
        hereString = true;
        i += 3;
      } else if (c === "<" && next === "<") {
        const header = /^<<(-?)[ \t]*((?:\\.|'[^'\n]*'|"[^"\n]*"|[^\s;&|<>()'"\\])+)/.exec(text.slice(i, i + 300));
        if (!header) {
          i += 2;
          continue;
        }
        heredocs.push({
          delimiter: header[2].replace(/['"\\]/g, ""),
          literal: /['"\\]/.test(header[2]),
          stripTabs: header[1] === "-",
          readers: [command],
        });
        i += header[0].length;
      } else {
        const operator = /^(&>>?|>>|>\||>&|<&|<>|[<>])/.exec(text.slice(i, i + 3))![0];
        i += operator.length;
        skipWord = text[i] !== "("; // `<(…)` holds a command, not a file name
      }
      continue;
    }
    if (c === "\n") {
      endCommand();
      i++;
      for (const h of heredocs) i = readHeredoc(text, i, h, out);
      heredocs = [];
      continue;
    }
    if (c === ")" && nested && depth === 0) {
      endCommand();
      return i + 1;
    }
    if (c === "(" && !started && arithmeticEnd(text, i) > 0) {
      i = arithmeticEnd(text, i); // `(( n << 2 ))` is not a heredoc
      continue;
    }
    if (c === "(" || c === ")") {
      if (c === "(") depth++;
      else if (depth > 0) depth--;
      endCommand();
    } else if (c === "|") {
      endCommand(next !== "|");
      if (next === "|" || next === "&") i++;
    } else if (c === ";" || c === "&") {
      endCommand();
    } else if (/\s/.test(c)) {
      endWord();
    } else {
      word += c;
      started = true;
    }
    i++;
  }
  endCommand();
  return i;
}

// Where the arithmetic `((…))` opening at `open` ends, or 0 if it is really a subshell inside another.
function arithmeticEnd(text: string, open: number): number {
  if (text[open] !== "(" || text[open + 1] !== "(") return 0;
  const inner = /^\(\(([^\n]{0,500}?)\)\)/.exec(text.slice(open, open + 510));
  return inner && !/[\w$)]\s+[\w$-]*[a-z]/i.test(inner[1]) ? open + inner[0].length : 0;
}

// Reads one heredoc body starting at the line `pos`, and returns the position after its closing line.
function readHeredoc(text: string, pos: number, h: Heredoc, out: ShellCommand[]): number {
  let end = pos;
  let after = text.length;
  while (end < text.length) {
    const eol = text.indexOf("\n", end);
    const line = text.slice(end, eol < 0 ? text.length : eol).replace(/\r$/, "");
    if ((h.stripTabs ? line.replace(/^\t+/, "") : line) === h.delimiter) {
      after = eol < 0 ? text.length : eol + 1;
      break;
    }
    if (eol < 0) {
      end = text.length;
      break;
    }
    end = eol + 1;
  }
  const body = text.slice(pos, end);
  for (const reader of h.readers) reader.stdin += body;
  if (!h.literal) expandSubstitutions(body, out);
  return after;
}

// In an unquoted heredoc the shell still runs `$(…)` and backticks; quotes and `#` are plain text there.
function expandSubstitutions(body: string, out: ShellCommand[]): void {
  for (let i = 0; i < body.length; i++) {
    if (body[i] === "\\") i++;
    else if (body[i] === "$" && body[i + 1] === "(") i = parseUntil(body, i + 2, true, out) - 1;
    else if (body[i] === "`") {
      const end = body.indexOf("`", i + 1);
      parseUntil(body.slice(i + 1, end < 0 ? body.length : end), 0, false, out);
      i = end < 0 ? body.length : end;
    }
  }
}
