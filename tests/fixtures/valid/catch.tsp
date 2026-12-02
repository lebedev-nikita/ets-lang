import { Effect } from "effect";

error NotFound { id: number }
error Timeout {}
error Unavailable {}
error LoadFailed { cause: unknown }

declare const find: (id: number) => Effect.Effect<string, NotFound | Timeout | Unavailable>;

// Every error is handled.
effect function withFallback(id: number) {
  const name = find(id)! catch (e: NotFound) {
    return `guest ${e.id}`;
  } catch (e: Timeout | Unavailable) {
    return `retry later: ${e._tag}`;
  };
  return name;
}
export const handled: Effect.Effect<string, never> = withFallback(1);

// Errors without a clause propagate.
effect function partly(id: number) {
  return find(id)! catch (e: NotFound) {
    return "guest";
  };
}
export const propagated: Effect.Effect<string, Timeout | Unavailable> = partly(1);

// A handler maps errors to another error.
effect function mapped(id: number) {
  return find(id)! catch (e) {
    throw new LoadFailed({ cause: e });
  };
}
export const remapped: Effect.Effect<string, LoadFailed> = mapped(1);

// Clauses are alternatives: an error thrown by a handler skips later clauses.
effect function alternatives(id: number) {
  return find(id)! catch (e: NotFound) {
    throw new Timeout();
  } catch (e) {
    return "other";
  };
}
export const alternative: Effect.Effect<string, Timeout> = alternatives(1);

// The caught error can be the value.
const failure: Effect.Effect<NotFound | Timeout | Unavailable | string> = effect {
  return find(1)! catch (e) {
    return e;
  };
};
export { failure };
