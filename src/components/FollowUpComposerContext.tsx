"use client";

import { createContext } from "react";

export const FollowUpComposerContext = createContext<{
  workId: string;
  disabled: boolean;
  insertPath(path: string): void;
  activePanel?: string;
  openPanel?(panelId: string): void;
} | null>(null);
