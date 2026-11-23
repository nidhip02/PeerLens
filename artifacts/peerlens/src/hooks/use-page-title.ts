import { useEffect } from "react";
export function usePageTitle(title: string) {
  useEffect(() => {
    document.title = title ? title + " \u2014 PeerLens" : "PeerLens";
  }, [title]);
}
