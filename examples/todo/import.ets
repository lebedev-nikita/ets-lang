import { FileSystem, Schema } from "effect";
import { parse } from "yaml";

export error InvalidImport { path: string; reason: string }

const Titles = Schema.Array(Schema.NonEmptyString);

/** Reads todo titles from a YAML list, such as `- Buy milk`. */
export effect function readTitles(path: string) {
  const text = FileSystem.FileSystem!.readFileString(path)!;
  // `parse` from the `yaml` package throws YAMLParseError on invalid input.
  const data = try parse(text)! catch (e) {
    throw new InvalidImport({ path, reason: String(e.cause) });
  };
  return Schema.decodeUnknownEffect(Titles)(data)! catch (e: Schema.SchemaError) {
    throw new InvalidImport({ path, reason: e.message });
  };
}
