import { useQueryClient } from "@tanstack/react-query";
import { getGetPauseStateQueryKey, useGetPauseState, useSetPauseState } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";

// The kill switch: stops every draft check and every AI call until resumed.
export function PauseSwitch() {
  const queryClient = useQueryClient();
  const state = useGetPauseState();
  const set = useSetPauseState({ mutation: { onSuccess: () => queryClient.invalidateQueries({ queryKey: getGetPauseStateQueryKey() }) } });
  const paused = state.data?.paused;
  return (
    <section className={`mb-10 max-w-prose border-l-2 pl-4 ${paused ? "border-destructive" : "border-border"}`} data-testid="section-pause">
      <h2 className="text-xl font-medium">Checking switch</h2>
      {state.isLoading ? (
        <p className="mt-2 text-sm text-muted-foreground">Loading…</p>
      ) : state.isError ? (
        <p className="mt-2 text-sm text-destructive" role="alert">The state could not be loaded.</p>
      ) : (
        <>
          <p className="mt-2 text-sm leading-relaxed text-foreground" role="status" data-testid="text-pause-state">
            {paused ? "Checking is STOPPED. No draft check runs and no AI model is asked." : "Checking is running."}
          </p>
          <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
            Stopping takes effect at the next step of a running check. Finished work stays saved and waiting drafts carry on after you resume. Checking also starts out stopped after a restart until you resume it here.
          </p>
          <Button
            variant={paused ? "default" : "destructive"}
            className="mt-4 rounded-sm"
            disabled={set.isPending}
            onClick={() => set.mutate({ data: { paused: !paused } })}
            data-testid="button-toggle-pause"
          >
            {set.isPending ? "Saving…" : paused ? "Resume checking" : "Stop all checking"}
          </Button>
          {set.isError && <p className="mt-3 text-sm text-destructive" role="alert">That could not be saved. Please try again.</p>}
        </>
      )}
    </section>
  );
}
