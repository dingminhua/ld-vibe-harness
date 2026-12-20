import type { ComponentType } from 'react';
import {
  Activity,
  BrainCircuit,
  CircleHelp,
  ClipboardCheck,
  Cog,
  Compass,
  FileText,
  ClipboardList,
  GitCommit,
  Github,
  GitPullRequestArrow,
  FolderTree,
  Globe2,
  Info,
  LayoutDashboard,
  Lightbulb,
  Link2,
  Ruler,
  ShieldCheck,
  Sparkles,
  Target,
  UserRound,
  Workflow,
  type LucideProps,
} from 'lucide-react';

type SemanticIconComponent = ComponentType<LucideProps>;

function GitHubSilhouetteIcon({ size = 16, className, ...props }: LucideProps) {
  return <Github size={size} strokeWidth={0} fill="currentColor" className={className} {...props} />;
}

// eslint-disable-next-line react-refresh/only-export-components
export const OBJECT_TYPE_ICONS: Record<string, SemanticIconComponent> = {
  pitfall: Lightbulb,
  intent: Sparkles,
  norm: Ruler,
  goal: Target,
  change: GitCommit,
  commit: GitHubSilhouetteIcon,
  changelog: GitHubSilhouetteIcon,
};

const COLLECTION_ICONS: Record<string, SemanticIconComponent> = {
  plan: ClipboardList,
  properties: FileText,
  docs: FileText,
  related: Link2,
  progress: Workflow,
};

// eslint-disable-next-line react-refresh/only-export-components
export const NAV_ICONS: Record<string, SemanticIconComponent> = {
  cognition: LayoutDashboard,
  projectFiles: FolderTree,
  changes: GitPullRequestArrow,
  changelog: GitHubSilhouetteIcon,
  help: CircleHelp,
  diagnostics: Activity,
  federation: Globe2,
  settings: Cog,
};

// eslint-disable-next-line react-refresh/only-export-components
export const HELP_TAB_ICONS: Record<string, SemanticIconComponent> = {
  overview: Compass,
  workflow: ShieldCheck,
  reference: ClipboardCheck,
};

// eslint-disable-next-line react-refresh/only-export-components
export const HELP_ICONS: Record<string, SemanticIconComponent> = {
  ai: BrainCircuit,
  human: UserRound,
  info: Info,
};

type SemanticIconProps = Omit<LucideProps, 'ref'> & {
  type?: string | null;
};

export function ObjectTypeIcon({ type, size = 14, ...props }: SemanticIconProps) {
  const Icon = type ? (OBJECT_TYPE_ICONS[type] ?? Link2) : Link2;
  return <Icon size={size} aria-hidden="true" {...props} />;
}

export function CollectionTitleIcon({ type, size = 14, ...props }: SemanticIconProps) {
  const Icon = type ? (COLLECTION_ICONS[type] ?? Link2) : Link2;
  return <Icon size={size} aria-hidden="true" {...props} />;
}
