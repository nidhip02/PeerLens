import { useEffect, useRef } from "react";
import { useLocation } from "wouter";
import { useRecordEvent } from "@workspace/api-client-react";

export function PageVisitTracker() {
  const [location] = useLocation();
  const { mutate } = useRecordEvent();
  const mutateRef = useRef(mutate);
  mutateRef.current = mutate;
  useEffect(() => {
    try {
      mutateRef.current({ data: { type: "page_visit" } }, { onError: () => {} });
    } catch {
      /* ignore */
    }
  }, [location]);
  return null;
}
