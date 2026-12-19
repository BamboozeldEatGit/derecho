"use client";

import { useBroadcastAutoApply } from "@/lib/useBroadcastAutoApply";

export default function BroadcastAutoApplyProvider() {
  useBroadcastAutoApply();
  return null;
}
