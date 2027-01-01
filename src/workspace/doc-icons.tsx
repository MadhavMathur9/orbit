import React from "react";

interface IconProps {
  size?: number;
  className?: string;
}

const makeIcon =
  (defaultSize: number, body: React.ReactNode) =>
  ({ size = defaultSize, className }: IconProps) => (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      {body}
    </svg>
  );

const makeFillIcon =
  (defaultSize: number, body: React.ReactNode) =>
  ({ size = defaultSize, className }: IconProps) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
      {body}
    </svg>
  );

/* Header & Shell Icons */
export const OrbitIcon = ({ size = 17, className }: IconProps) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    <circle cx="12" cy="12" r="6.2" stroke="currentColor" strokeWidth="1.65" />
    <ellipse cx="12" cy="12" rx="10.4" ry="4.2" transform="rotate(-28 12 12)" stroke="currentColor" strokeOpacity="0.6" strokeWidth="1.35" />
  </svg>
);

export const SwapIcon = makeIcon(14, <><path d="M7 16V4m0 0L3 8m4-4 4 4" /><path d="M17 8v12m0 0 4-4m-4 4-4-4" /></>);
export const ChatIcon = makeIcon(14, <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />);
export const VoiceIcon = makeIcon(14, <><rect x="9" y="2" width="6" height="11" rx="3" /><path d="M5 10a7 7 0 0 0 14 0M12 17v4M8 21h8" /></>);
export const MicOffIcon = makeIcon(14, <><path d="M2 2l20 20" /><path d="M18.89 13.23A7 7 0 0 0 19 10M5 10a7 7 0 0 0 10.5 6.06" /><path d="M9 5a3 3 0 0 1 6 0v5M12 17v4M8 21h8" /></>);
export const MusicIcon = makeIcon(14, <><path d="M9 18V5l12-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="18" cy="16" r="3" /></>);
export const ChevronDownIcon = makeIcon(12, <path d="m6 9 6 6 6-6" />);

export const PlayIcon = makeFillIcon(13, <path d="M6 4l15 8-15 8V4z" />);
export const PauseIcon = makeFillIcon(13, <><rect x="6" y="4" width="4.5" height="16" rx="1" /><rect x="13.5" y="4" width="4.5" height="16" rx="1" /></>);
export const SkipNextIcon = makeFillIcon(13, <><path d="M5 4l10 8-10 8V4z" /><rect x="17" y="4" width="2.5" height="16" rx="0.8" /></>);
export const SkipPrevIcon = makeFillIcon(13, <><path d="M19 4 9 12l10 8V4z" /><rect x="4.5" y="4" width="2.5" height="16" rx="0.8" /></>);

export const VolumeIcon = makeIcon(13, <><path d="M11 5L6 9H2v6h4l5 4V5z" /><path d="M15.54 8.46a5 5 0 0 1 0 7.07" /></>);
export const VolumeMuteIcon = makeIcon(13, <><path d="M11 5L6 9H2v6h4l5 4V5z" /><path d="m22 9-6 6M16 9l6 6" /></>);

/* History / Board Controls */
export const UndoIcon = makeIcon(15, <><path d="M3 7v6h6" /><path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13" /></>);
export const RedoIcon = makeIcon(15, <><path d="M21 7v6h-6" /><path d="M3 17a9 9 0 0 1 9-9 9 9 0 0 1 6 2.3l3 2.7" /></>);
export const LockIcon = makeIcon(14, <><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></>);
export const UnlockIcon = makeIcon(14, <><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 7.6-1.7" /></>);
export const HandIcon = makeIcon(14, <><path d="M18 11V6a2 2 0 0 0-4 0v4" /><path d="M14 10V4a2 2 0 0 0-4 0v6" /><path d="M10 10.5V6a2 2 0 0 0-4 0v8" /><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.9-5.9-2.4L3.3 16.5a2 2 0 0 1 2.8-2.8L8 15.5" /></>);
export const PointerIcon = makeIcon(14, <path d="m4 4 7 17 2.5-7L21 11.5 4 4z" />);
export const RectIcon = makeIcon(14, <rect x="4" y="5" width="16" height="14" rx="2" />);
export const DiamondIcon = makeIcon(14, <path d="M12 3 21 12 12 21 3 12 12 3z" />);
export const EllipseIcon = makeIcon(14, <circle cx="12" cy="12" r="8" />);
export const ArrowIcon = makeIcon(14, <path d="M5 12h14M13 6l6 6-6 6" />);
export const LineIcon = makeIcon(14, <path d="M5 19 19 5" />);
export const PenIcon = makeIcon(14, <path d="M17 3a2.83 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />);
export const TextToolIcon = makeIcon(14, <path d="M4 7V4h16v3M9 20h6M12 4v16" />);
export const EraserIcon = makeIcon(14, <><path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21" /><path d="M22 21H7M5 11l9 9" /></>);
export const GridIcon = makeIcon(14, <><rect x="3" y="3" width="18" height="18" rx="2" /><path d="M3 9h18M3 15h18M9 3v18M15 3v18" /></>);
export const TrashIcon = makeIcon(14, <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6" />);
export const ZoomInIcon = makeIcon(13, <path d="M12 5v14M5 12h14" />);
export const ZoomOutIcon = makeIcon(13, <path d="M5 12h14" />);
export const FitIcon = makeIcon(13, <path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3" />);

/* Document Formatting Icons */
export const BoldIcon = makeIcon(15, <><path d="M6 4h8a4 4 0 0 1 4 4 4 4 0 0 1-4 4H6z" /><path d="M6 12h9a4 4 0 0 1 4 4 4 4 0 0 1-4 4H6z" /></>);
export const ItalicIcon = makeIcon(15, <><line x1="19" y1="4" x2="10" y2="4" /><line x1="14" y1="20" x2="5" y2="20" /><line x1="15" y1="4" x2="9" y2="20" /></>);
export const UnderlineIcon = makeIcon(15, <><path d="M6 4v6a6 6 0 0 0 12 0V4" /><line x1="4" y1="20" x2="20" y2="20" /></>);
export const StrikeIcon = makeIcon(15, <><path d="M16 4H9a3 3 0 0 0-2.83 4" /><path d="M14 12a4 4 0 0 1 0 8H6" /><line x1="4" y1="12" x2="20" y2="12" /></>);
export const InlineCodeIcon = makeIcon(15, <><polyline points="16 18 22 12 16 6" /><polyline points="8 6 2 12 8 18" /></>);
export const ClearFormatIcon = makeIcon(15, <><path d="M4 7V4h16v3M5 20h6M13 4l-3 11" /><path d="m16 15 5 5M21 15l-5 5" /></>);
export const HighlightIcon = makeIcon(15, <><path d="m9 11-6 6v3h9l3-3" /><path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4" /></>);
export const AlignLeftIcon = makeIcon(15, <><line x1="21" y1="6" x2="3" y2="6" /><line x1="15" y1="12" x2="3" y2="12" /><line x1="17" y1="18" x2="3" y2="18" /></>);
export const AlignCenterIcon = makeIcon(15, <><line x1="21" y1="6" x2="3" y2="6" /><line x1="17" y1="12" x2="7" y2="12" /><line x1="19" y1="18" x2="5" y2="18" /></>);
export const AlignRightIcon = makeIcon(15, <><line x1="21" y1="6" x2="3" y2="6" /><line x1="21" y1="12" x2="9" y2="12" /><line x1="21" y1="18" x2="7" y2="18" /></>);
export const AlignJustifyIcon = makeIcon(15, <><line x1="21" y1="6" x2="3" y2="6" /><line x1="21" y1="12" x2="3" y2="12" /><line x1="21" y1="18" x2="3" y2="18" /></>);
export const BulletListIcon = makeIcon(15, <><line x1="9" y1="6" x2="20" y2="6" /><line x1="9" y1="12" x2="20" y2="12" /><line x1="9" y1="18" x2="20" y2="18" /><circle cx="4.5" cy="6" r="1" fill="currentColor" stroke="none" /><circle cx="4.5" cy="12" r="1" fill="currentColor" stroke="none" /><circle cx="4.5" cy="18" r="1" fill="currentColor" stroke="none" /></>);
export const OrderedListIcon = makeIcon(15, <><line x1="10" y1="6" x2="21" y2="6" /><line x1="10" y1="12" x2="21" y2="12" /><line x1="10" y1="18" x2="21" y2="18" /><path d="M4 6h1v4M4 10h2M6 18H4c0-1 2-2 2-3s-1-1.5-2-1" /></>);
export const TaskListIcon = makeIcon(15, <><rect x="3" y="5" width="6" height="6" rx="1" /><path d="m3 17 2 2 4-4" /><line x1="13" y1="8" x2="21" y2="8" /><line x1="13" y1="17" x2="21" y2="17" /></>);
export const IndentIcon = makeIcon(15, <><line x1="21" y1="6" x2="11" y2="6" /><line x1="21" y1="12" x2="11" y2="12" /><line x1="21" y1="18" x2="3" y2="18" /><path d="m3 6 4 3-4 3" /></>);
export const OutdentIcon = makeIcon(15, <><line x1="21" y1="6" x2="11" y2="6" /><line x1="21" y1="12" x2="11" y2="12" /><line x1="21" y1="18" x2="3" y2="18" /><path d="m7 6-4 3 4 3" /></>);
export const TableIcon = makeIcon(15, <><rect x="3" y="4" width="18" height="16" rx="2" /><line x1="3" y1="10" x2="21" y2="10" /><line x1="9" y1="10" x2="9" y2="20" /><line x1="15" y1="10" x2="15" y2="20" /></>);
export const LinkIcon = makeIcon(15, <><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" /><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" /></>);
export const ImageIcon = makeIcon(15, <><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="8.5" cy="9.5" r="1.5" /><path d="m21 16-5-5L5 20" /></>);
export const DividerIcon = makeIcon(15, <><line x1="3" y1="12" x2="21" y2="12" /><path d="M7 6h10M7 18h10" strokeOpacity="0.45" /></>);
export const OutlineIcon = makeIcon(15, <><line x1="4" y1="6" x2="16" y2="6" /><line x1="8" y1="12" x2="20" y2="12" /><line x1="8" y1="18" x2="18" y2="18" /><circle cx="4" cy="12" r="1" fill="currentColor" stroke="none" /><circle cx="4" cy="18" r="1" fill="currentColor" stroke="none" /></>);
export const SearchIcon = makeIcon(15, <><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></>);
export const PageWidthIcon = makeIcon(15, <><path d="M4 5v14M20 5v14" /><path d="M8 12h8M10 9l-2 3 2 3M14 9l2 3-2 3" /></>);
export const CalloutIcon = makeIcon(14, <><rect x="3" y="4" width="18" height="16" rx="2" /><line x1="12" y1="9" x2="12" y2="13" /><circle cx="12" cy="16" r="0.8" fill="currentColor" stroke="none" /></>);
export const QuoteIcon = makeIcon(14, <path d="M10 7H5v5h5v5H5M19 7h-5v5h5v5h-5" />);
export const PlusIcon = makeIcon(14, <path d="M12 5v14M5 12h14" />);
export const CloseIcon = makeIcon(14, <path d="M18 6 6 18M6 6l12 12" />);

/* Left Control Rail & Crew Icons */
export const DashboardIcon = makeIcon(15, <><rect x="3" y="3" width="7.5" height="7.5" rx="1.5" /><rect x="13.5" y="3" width="7.5" height="7.5" rx="1.5" /><rect x="3" y="13.5" width="7.5" height="7.5" rx="1.5" /><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.5" /></>);
export const PublishIcon = makeIcon(15, <><circle cx="12" cy="12" r="9" /><path d="M3.6 9h16.8M3.6 15h16.8" /><path d="M12 3a14 14 0 0 1 0 18 14 14 0 0 1 0-18z" /></>);
export const ShareIcon = makeIcon(15, <><circle cx="18" cy="5" r="2.5" /><circle cx="6" cy="12" r="2.5" /><circle cx="18" cy="19" r="2.5" /><path d="m8.2 10.9 7.6-4.8M8.2 13.1l7.6 4.8" /></>);
export const ExportIcon = makeIcon(15, <><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><path d="m7 10 5 5 5-5M12 15V3" /></>);
export const ImportIcon = makeIcon(15, <><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><path d="m17 8-5-5-5 5M12 3v12" /></>);
export const SaveIcon = makeIcon(15, <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />);
export const ShieldIcon = makeIcon(15, <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />);
export const CrewIcon = makeIcon(15, <><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M22 21v-2a4 4 0 0 0-3-3.87" /><path d="M16 3.13a4 4 0 0 1 0 7.75" /></>);
export const CrownIcon = makeIcon(12, <><path d="m2 17 2-9 5 4 3-6 3 6 5-4 2 9H2z" /><path d="M4 20h16" /></>);
export const EyeIcon = makeIcon(13, <><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z" /><circle cx="12" cy="12" r="3" /></>);
export const DocSpaceIcon = makeIcon(13, <><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><path d="M14 2v6h6M8 13h8M8 17h6" /></>);
export const BoardSpaceIcon = makeIcon(13, <><rect x="3" y="3" width="8" height="8" rx="1.5" /><circle cx="17" cy="17" r="4" /><path d="m14 6 6-3-2 6" /></>);
export const KickUserIcon = makeIcon(13, <><path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" /><circle cx="8.5" cy="7" r="4" /><path d="m17 8 5 5M22 8l-5 5" /></>);

/* Google Docs Parity & Nebula AI Icons */
export const NebulaLogoIcon = makeIcon(
  14,
  <>
    <path
      d="M12 2.4L14.1 9.9L21.6 12L14.1 14.1L12 21.6L9.9 14.1L2.4 12L9.9 9.9Z"
      fill="currentColor"
      stroke="none"
    />
    <ellipse
      cx="12"
      cy="12"
      rx="9.8"
      ry="4.1"
      transform="rotate(-30 12 12)"
      strokeWidth="1.5"
      opacity="0.72"
    />
    <circle cx="18.6" cy="5.6" r="1.25" fill="currentColor" stroke="none" />
  </>
);
export const SparklesIcon = NebulaLogoIcon;
export const CommentIcon = makeIcon(14, <><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /><path d="M8 9h8M8 13h5" /></>);
export const HistoryIcon = makeIcon(14, <><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5" /><path d="M12 7v5l3 2" /></>);
export const PaintRollerIcon = makeIcon(14, <><rect x="3" y="3" width="14" height="6" rx="1.5" /><path d="M17 6h2a2 2 0 0 1 2 2v2a2 2 0 0 1-2 2h-7v3" /><rect x="10" y="15" width="4" height="6" rx="1" /></>);
export const LineSpacingIcon = makeIcon(14, <><path d="M11 6h10M11 12h10M11 18h10" /><path d="M5 5v14M3 7l2-2 2 2M3 17l2 2 2-2" /></>);
export const PageBreakIcon = makeIcon(14, <><path d="M5 3v5h14V3M5 21v-5h14v5" /><path d="M3 12h3M10.5 12h3M18 12h3" /></>);
export const SuperscriptIcon = makeIcon(14, <><path d="m4 19 8-8m0 8-8-8" /><path d="M16 9V5l-2 1.5" /></>);
export const SubscriptIcon = makeIcon(14, <><path d="m4 15 8-8m0 8-8-8" /><path d="M16 19v-4l-2 1.5" /></>);
export const SuggestIcon = makeIcon(14, <><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 1 1 3 3L7 19l-4 1 1-4Z" /></>);
export const CheckIcon = makeIcon(13, <path d="M20 6 9 17l-5-5" />);
export const SunIcon = makeIcon(15, <><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" /></>);
export const MoonIcon = makeIcon(15, <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />);
export const PanelLeftCloseIcon = makeIcon(15, <><rect x="3" y="3" width="18" height="18" rx="2" /><path d="M9 3v18M16 15l-3-3 3-3" /></>);
export const PanelLeftOpenIcon = makeIcon(15, <><rect x="3" y="3" width="18" height="18" rx="2" /><path d="M9 3v18M14 9l3 3-3 3" /></>);
export const MaximizeIcon = makeIcon(12, <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />);
export const MinimizeIcon = makeIcon(12, <path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7" />);
export const SyncCheckIcon = makeIcon(12, <><circle cx="12" cy="12" r="9" /><path d="m8.5 12.2 2.3 2.3 4.7-4.8" /></>);
export const OfflineLocalIcon = makeIcon(12, <><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" /></>);
export const ShieldCheckIcon = makeIcon(16, <><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /><path d="m9 12 2 2 4-4" /></>);
export const InfoIcon = makeIcon(15, <><circle cx="12" cy="12" r="9" /><path d="M12 16v-4" /><circle cx="12" cy="8" r="0.6" fill="currentColor" /></>);
