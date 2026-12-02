import {
  addSegment,
  type EncodedSourceMap,
  GenMapping,
  setSourceContent,
  toEncodedMap,
} from "@jridgewell/gen-mapping";
import { type ContentMapperDiagnostic, SpanMapKind } from "ts-content-mapper";
import { API } from "typescript/async";
import { loadFeatures } from "./features.ts";
import { createTransformer, type Transformer } from "./transform.ts";

export interface CompileResult {
  /** TypeScript code; types still need to be stripped before running it. */
  readonly code: string;
  /** Source map from `code` back to the `.tsp` source. */
  readonly map: EncodedSourceMap;
  /** Language errors; the code should not run when there are any. */
  readonly diagnostics: readonly ContentMapperDiagnostic[];
}

export type Compile = (source: string, fileName: string) => Promise<CompileResult>;

export interface Compiler {
  readonly compile: Compile;
  /** Stops the TypeScript process. */
  readonly close: () => Promise<void>;
}

/**
 * Creates a compiler from `.tsp` to TypeScript for build tools and runtimes.
 * Features come from the nearest tsconfig.json of each file.
 *
 * The TypeScript process that parses source is started on demand and stopped
 * after `idleMs` without compilations, so it does not keep a program alive.
 */
export function createCompiler({ idleMs = 100 }: { idleMs?: number } = {}): Compiler {
  let current: { api: API; transform: Transformer } | undefined;
  let active = 0;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;

  const close = async () => {
    clearTimeout(idleTimer);
    const closing = current;
    current = undefined;
    await closing?.api.close();
  };

  const compile: Compile = async (source, fileName) => {
    clearTimeout(idleTimer);
    active++;
    try {
      if (current === undefined) {
        const api = new API();
        current = { api, transform: createTransformer(api) };
      }
      const features = await loadFeatures(current.api, fileName);
      const { text, mappings = [], diagnostics = [] } = await current.transform(source, features);
      return { code: text, map: sourceMap(fileName, source, text, mappings), diagnostics };
    } finally {
      active--;
      if (active === 0) {
        idleTimer = setTimeout(() => void close(), idleMs);
        idleTimer.unref?.();
      }
    }
  };

  return { compile, close };
}

type SpanMapping = readonly [
  virtualStart: number,
  virtualLength: number,
  originalStart: number,
  originalLength: number,
  kind: SpanMapKind,
  features?: number,
];

/**
 * Converts span mappings to a source map. Verbatim spans get a segment at the
 * start of every line and every token, so stack traces point at exact columns.
 */
function sourceMap(
  fileName: string,
  source: string,
  code: string,
  mappings: readonly SpanMapping[],
): EncodedSourceMap {
  const map = new GenMapping({ file: `${fileName}.ts` });
  setSourceContent(map, fileName, source);
  const toGenerated = lineColumn(code);
  const toSource = lineColumn(source);

  const segment = (generated: number, original: number) => {
    const [line, column] = toGenerated(generated);
    const [sourceLine, sourceColumn] = toSource(original);
    addSegment(map, line, column, fileName, sourceLine, sourceColumn);
  };

  for (const [virtualStart, virtualLength, originalStart, , kind] of mappings) {
    segment(virtualStart, originalStart);
    if (kind === SpanMapKind.Verbatim) {
      for (let offset = 1; offset < virtualLength; offset++) {
        const previous = code[virtualStart + offset - 1] ?? "";
        const current = code[virtualStart + offset] ?? "";
        const startsToken = /[\s(){}[\],;.]/.test(previous) && /[^\s]/.test(current);
        if (startsToken || previous === "\n")
          segment(virtualStart + offset, originalStart + offset);
      }
    }
    // Generated code after the span has no source position.
    const [line, column] = toGenerated(virtualStart + virtualLength);
    addSegment(map, line, column);
  }
  return toEncodedMap(map);
}

/** Converts string offsets to zero-based lines and columns. */
function lineColumn(text: string): (offset: number) => [line: number, column: number] {
  const lineStarts = [0];
  for (let index = 0; index < text.length; index++) {
    if (text[index] === "\n") lineStarts.push(index + 1);
  }
  return (offset) => {
    let low = 0;
    let high = lineStarts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if ((lineStarts[middle] ?? 0) <= offset) low = middle;
      else high = middle - 1;
    }
    return [low, offset - (lineStarts[low] ?? 0)];
  };
}

/** Formats a language error as `file:line:column - tsplus<code>: message`. */
export function formatDiagnostic(
  fileName: string,
  source: string,
  { start, code, messageText }: ContentMapperDiagnostic,
): string {
  const [line, column] = lineColumn(source)(start);
  return `${fileName}:${line + 1}:${column + 1} - tsplus${code}: ${messageText}`;
}

/** Appends a source map as an inline `sourceMappingURL` comment. */
export function withInlineSourceMap(code: string, map: EncodedSourceMap): string {
  const encoded = Buffer.from(JSON.stringify(map)).toString("base64");
  return `${code}\n//# sourceMappingURL=data:application/json;base64,${encoded}\n`;
}
