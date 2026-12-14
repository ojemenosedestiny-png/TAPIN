"use client";

import { useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { reviewReport } from "./actions";

export function ReviewButtons({ reportId }: { reportId: string }) {
  const [pending, start] = useTransition();
  const go = (d: "restore" | "delete") => start(async () => {
    if (d === "delete" && !confirm("Delete this Moment for everyone?")) return;
    const r = await reviewReport(reportId, d);
    if (r.ok) toast.success(d === "delete" ? "Deleted." : "Shown to families again."); else toast.error(r.error ?? "Couldn't save.");
  });
  return (
    <span className="flex gap-2">
      <Button size="sm" variant="outline" disabled={pending} onClick={() => go("restore")}>Show again</Button>
      <Button size="sm" variant="outline" disabled={pending} onClick={() => go("delete")}>Delete</Button>
    </span>
  );
}
