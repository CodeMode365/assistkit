import { useEffect, useState } from "react";
import { createDemoServer, type DemoServer, type DemoServerOptions } from "./runtime";

export interface DemoServerState {
  readonly server: DemoServer | undefined;
  readonly error: string | undefined;
}

/**
 * Starts an in-tab AssistKit server and shuts it down on unmount. `makeOptions` is read when the
 * server starts; change `key` to start a fresh server with new options.
 */
export function useDemoServer(makeOptions: () => DemoServerOptions, key: string): DemoServerState {
  const [state, setState] = useState<DemoServerState>({ server: undefined, error: undefined });
  useEffect(() => {
    let cancelled = false;
    let created: DemoServer | undefined;
    createDemoServer(makeOptions()).then(
      (server) => {
        if (cancelled) {
          void server.dispose();
          return;
        }
        created = server;
        setState({ server, error: undefined });
      },
      (error: unknown) => {
        if (!cancelled) setState({ server: undefined, error: error instanceof Error ? error.message : String(error) });
      },
    );
    return () => {
      cancelled = true;
      setState({ server: undefined, error: undefined });
      if (created) void created.dispose();
    };
    // makeOptions is read once per key on purpose: callers pass inline functions.
  }, [key]);
  return state;
}
