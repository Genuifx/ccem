import { createContext, useContext } from 'react';
import type { CcemSessionLinkSource } from './sessionLinks';

export interface WorkspaceSessionLinkRequest {
  runtimeId: string;
  provider?: CcemSessionLinkSource | null;
  projectDir?: string | null;
}

export interface WorkspaceSessionLinkTarget {
  openSession: (target: WorkspaceSessionLinkRequest) => void | Promise<void>;
}

export const WorkspaceSessionLinkContext = createContext<WorkspaceSessionLinkTarget | null>(null);
export const useWorkspaceSessionLinks = () => useContext(WorkspaceSessionLinkContext);
