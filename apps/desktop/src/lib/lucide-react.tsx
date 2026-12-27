/**
 * Lucide-compatible icon surface backed by Hugeicons.
 * App code imports from `@/lib/lucide-react` with the old Lucide names/API.
 */
import {
  forwardRef,
  type ForwardRefExoticComponent,
  type RefAttributes,
  type SVGProps,
} from 'react';
import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react';
// Import individual icons so the compiler need not parse the full catalog.
import DiscordIcon from '@hugeicons/core-free-icons/DiscordIcon';
import SlackIcon from '@hugeicons/core-free-icons/SlackIcon';
import TelegramIcon from '@hugeicons/core-free-icons/TelegramIcon';
import WechatIcon from '@hugeicons/core-free-icons/WechatIcon';
import Activity01Icon from '@hugeicons/core-free-icons/Activity01Icon';
import Alert02Icon from '@hugeicons/core-free-icons/Alert02Icon';
import AlertCircleIcon from '@hugeicons/core-free-icons/AlertCircleIcon';
import AppWindowIcon from '@hugeicons/core-free-icons/AppWindowIcon';
import Archive01Icon from '@hugeicons/core-free-icons/Archive01Icon';
import ArchiveRestoreIcon from '@hugeicons/core-free-icons/ArchiveRestoreIcon';
import ArrowDown01Icon from '@hugeicons/core-free-icons/ArrowDown01Icon';
import ArrowLeft01Icon from '@hugeicons/core-free-icons/ArrowLeft01Icon';
import ArrowRight01Icon from '@hugeicons/core-free-icons/ArrowRight01Icon';
import ArrowUp01Icon from '@hugeicons/core-free-icons/ArrowUp01Icon';
import ArrowUpDoubleIcon from '@hugeicons/core-free-icons/ArrowUpDoubleIcon';
import ArrowUpDownIcon from '@hugeicons/core-free-icons/ArrowUpDownIcon';
import AttachmentIcon from '@hugeicons/core-free-icons/AttachmentIcon';
import BadgeAlertIcon from '@hugeicons/core-free-icons/BadgeAlertIcon';
import BarChartIcon from '@hugeicons/core-free-icons/BarChartIcon';
import Book01Icon from '@hugeicons/core-free-icons/Book01Icon';
import BookOpen01Icon from '@hugeicons/core-free-icons/BookOpen01Icon';
import BrainIcon from '@hugeicons/core-free-icons/BrainIcon';
import Bug01Icon from '@hugeicons/core-free-icons/Bug01Icon';
import Building02Icon from '@hugeicons/core-free-icons/Building02Icon';
import Cancel01Icon from '@hugeicons/core-free-icons/Cancel01Icon';
import CancelCircleIcon from '@hugeicons/core-free-icons/CancelCircleIcon';
import CheckListIcon from '@hugeicons/core-free-icons/CheckListIcon';
import CheckmarkCircle02Icon from '@hugeicons/core-free-icons/CheckmarkCircle02Icon';
import CircleIcon from '@hugeicons/core-free-icons/CircleIcon';
import ClipboardCheckIcon from '@hugeicons/core-free-icons/ClipboardCheckIcon';
import ClipboardIcon from '@hugeicons/core-free-icons/ClipboardIcon';
import Clock01Icon from '@hugeicons/core-free-icons/Clock01Icon';
import Clock04Icon from '@hugeicons/core-free-icons/Clock04Icon';
import CommandIcon from '@hugeicons/core-free-icons/CommandIcon';
import ComputerIcon from '@hugeicons/core-free-icons/ComputerIcon';
import ComputerPhoneSyncIcon from '@hugeicons/core-free-icons/ComputerPhoneSyncIcon';
import Copy01Icon from '@hugeicons/core-free-icons/Copy01Icon';
import DashboardSpeed01Icon from '@hugeicons/core-free-icons/DashboardSpeed01Icon';
import Delete02Icon from '@hugeicons/core-free-icons/Delete02Icon';
import DiamondIcon from '@hugeicons/core-free-icons/DiamondIcon';
import Dollar01Icon from '@hugeicons/core-free-icons/Dollar01Icon';
import Download01Icon from '@hugeicons/core-free-icons/Download01Icon';
import Edit02Icon from '@hugeicons/core-free-icons/Edit02Icon';
import File01Icon from '@hugeicons/core-free-icons/File01Icon';
import File02Icon from '@hugeicons/core-free-icons/File02Icon';
import FileCheckIcon from '@hugeicons/core-free-icons/FileCheckIcon';
import FileCodeIcon from '@hugeicons/core-free-icons/FileCodeIcon';
import FileEditIcon from '@hugeicons/core-free-icons/FileEditIcon';
import FileImageIcon from '@hugeicons/core-free-icons/FileImageIcon';
import FileScriptIcon from '@hugeicons/core-free-icons/FileScriptIcon';
import FileSpreadsheetIcon from '@hugeicons/core-free-icons/FileSpreadsheetIcon';
import Files01Icon from '@hugeicons/core-free-icons/Files01Icon';
import FireIcon from '@hugeicons/core-free-icons/FireIcon';
import FloppyDiskIcon from '@hugeicons/core-free-icons/FloppyDiskIcon';
import Folder01Icon from '@hugeicons/core-free-icons/Folder01Icon';
import FolderOpenIcon from '@hugeicons/core-free-icons/FolderOpenIcon';
import FolderSearchIcon from '@hugeicons/core-free-icons/FolderSearchIcon';
import FolderTreeIcon from '@hugeicons/core-free-icons/FolderTreeIcon';
import GitBranchIcon from '@hugeicons/core-free-icons/GitBranchIcon';
import GitCompareIcon from '@hugeicons/core-free-icons/GitCompareIcon';
import GitForkIcon from '@hugeicons/core-free-icons/GitForkIcon';
import GitPullRequestIcon from '@hugeicons/core-free-icons/GitPullRequestIcon';
import Globe02Icon from '@hugeicons/core-free-icons/Globe02Icon';
import GridViewIcon from '@hugeicons/core-free-icons/GridViewIcon';
import HashtagIcon from '@hugeicons/core-free-icons/HashtagIcon';
import HeartCheckIcon from '@hugeicons/core-free-icons/HeartCheckIcon';
import HelpCircleIcon from '@hugeicons/core-free-icons/HelpCircleIcon';
import Home01Icon from '@hugeicons/core-free-icons/Home01Icon';
import Idea01Icon from '@hugeicons/core-free-icons/Idea01Icon';
import Image01Icon from '@hugeicons/core-free-icons/Image01Icon';
import InformationCircleIcon from '@hugeicons/core-free-icons/InformationCircleIcon';
import Key01Icon from '@hugeicons/core-free-icons/Key01Icon';
import Layers01Icon from '@hugeicons/core-free-icons/Layers01Icon';
import LayoutTwoColumnIcon from '@hugeicons/core-free-icons/LayoutTwoColumnIcon';
import LeftToRightListBulletIcon from '@hugeicons/core-free-icons/LeftToRightListBulletIcon';
import Link01Icon from '@hugeicons/core-free-icons/Link01Icon';
import Link02Icon from '@hugeicons/core-free-icons/Link02Icon';
import LinkSquare01Icon from '@hugeicons/core-free-icons/LinkSquare01Icon';
import LinkSquare02Icon from '@hugeicons/core-free-icons/LinkSquare02Icon';
import Loading03Icon from '@hugeicons/core-free-icons/Loading03Icon';
import Mail01Icon from '@hugeicons/core-free-icons/Mail01Icon';
import Maximize01Icon from '@hugeicons/core-free-icons/Maximize01Icon';
import Message01Icon from '@hugeicons/core-free-icons/Message01Icon';
import Message02Icon from '@hugeicons/core-free-icons/Message02Icon';
import MessageBlockedIcon from '@hugeicons/core-free-icons/MessageBlockedIcon';
import MessageMultiple01Icon from '@hugeicons/core-free-icons/MessageMultiple01Icon';
import Minimize01Icon from '@hugeicons/core-free-icons/Minimize01Icon';
import MinusSignIcon from '@hugeicons/core-free-icons/MinusSignIcon';
import Moon02Icon from '@hugeicons/core-free-icons/Moon02Icon';
import MoreHorizontalIcon from '@hugeicons/core-free-icons/MoreHorizontalIcon';
import NewsIcon from '@hugeicons/core-free-icons/NewsIcon';
import Notification01Icon from '@hugeicons/core-free-icons/Notification01Icon';
import Notification03Icon from '@hugeicons/core-free-icons/Notification03Icon';
import PackageDeliveredIcon from '@hugeicons/core-free-icons/PackageDeliveredIcon';
import PackageIcon from '@hugeicons/core-free-icons/PackageIcon';
import PaintBoardIcon from '@hugeicons/core-free-icons/PaintBoardIcon';
import PanelBottomCloseIcon from '@hugeicons/core-free-icons/PanelBottomCloseIcon';
import PauseIcon from '@hugeicons/core-free-icons/PauseIcon';
import PencilEdit01Icon from '@hugeicons/core-free-icons/PencilEdit01Icon';
import PencilEdit02Icon from '@hugeicons/core-free-icons/PencilEdit02Icon';
import PinIcon from '@hugeicons/core-free-icons/PinIcon';
import PlayIcon from '@hugeicons/core-free-icons/PlayIcon';
import Plug01Icon from '@hugeicons/core-free-icons/Plug01Icon';
import PlusSignIcon from '@hugeicons/core-free-icons/PlusSignIcon';
import PlusSignSquareIcon from '@hugeicons/core-free-icons/PlusSignSquareIcon';
import QrCodeIcon from '@hugeicons/core-free-icons/QrCodeIcon';
import QuoteDownIcon from '@hugeicons/core-free-icons/QuoteDownIcon';
import RadioIcon from '@hugeicons/core-free-icons/RadioIcon';
import RefreshIcon from '@hugeicons/core-free-icons/RefreshIcon';
import Robot01Icon from '@hugeicons/core-free-icons/Robot01Icon';
import Rocket01Icon from '@hugeicons/core-free-icons/Rocket01Icon';
import RotateLeft01Icon from '@hugeicons/core-free-icons/RotateLeft01Icon';
import Undo02Icon from '@hugeicons/core-free-icons/Undo02Icon';
import RotateRight01Icon from '@hugeicons/core-free-icons/RotateRight01Icon';
import Route01Icon from '@hugeicons/core-free-icons/Route01Icon';
import Router01Icon from '@hugeicons/core-free-icons/Router01Icon';
import ScissorIcon from '@hugeicons/core-free-icons/ScissorIcon';
import ScrollIcon from '@hugeicons/core-free-icons/ScrollIcon';
import Search01Icon from '@hugeicons/core-free-icons/Search01Icon';
import SecurityBlockIcon from '@hugeicons/core-free-icons/SecurityBlockIcon';
import SecurityCheckIcon from '@hugeicons/core-free-icons/SecurityCheckIcon';
import SecurityWarningIcon from '@hugeicons/core-free-icons/SecurityWarningIcon';
import SentIcon from '@hugeicons/core-free-icons/SentIcon';
import ServerStack01Icon from '@hugeicons/core-free-icons/ServerStack01Icon';
import Settings01Icon from '@hugeicons/core-free-icons/Settings01Icon';
import Settings02Icon from '@hugeicons/core-free-icons/Settings02Icon';
import Share01Icon from '@hugeicons/core-free-icons/Share01Icon';
import Shield01Icon from '@hugeicons/core-free-icons/Shield01Icon';
import ShieldBanIcon from '@hugeicons/core-free-icons/ShieldBanIcon';
import SidebarLeft01Icon from '@hugeicons/core-free-icons/SidebarLeft01Icon';
import SidebarRight01Icon from '@hugeicons/core-free-icons/SidebarRight01Icon';
import SourceCodeCircleIcon from '@hugeicons/core-free-icons/SourceCodeCircleIcon';
import SourceCodeIcon from '@hugeicons/core-free-icons/SourceCodeIcon';
import SparklesIcon from '@hugeicons/core-free-icons/SparklesIcon';
import SquareIcon from '@hugeicons/core-free-icons/SquareIcon';
import SquareLock01Icon from '@hugeicons/core-free-icons/SquareLock01Icon';
import StarIcon from '@hugeicons/core-free-icons/StarIcon';
import Sun01Icon from '@hugeicons/core-free-icons/Sun01Icon';
import Target01Icon from '@hugeicons/core-free-icons/Target01Icon';
import TerminalIcon from '@hugeicons/core-free-icons/TerminalIcon';
import TestTube01Icon from '@hugeicons/core-free-icons/TestTube01Icon';
import Tick02Icon from '@hugeicons/core-free-icons/Tick02Icon';
import Timer01Icon from '@hugeicons/core-free-icons/Timer01Icon';
import TradeDownIcon from '@hugeicons/core-free-icons/TradeDownIcon';
import TradeUpIcon from '@hugeicons/core-free-icons/TradeUpIcon';
import UserCircleIcon from '@hugeicons/core-free-icons/UserCircleIcon';
import UserGroupIcon from '@hugeicons/core-free-icons/UserGroupIcon';
import ViewIcon from '@hugeicons/core-free-icons/ViewIcon';
import WorkflowSquare01Icon from '@hugeicons/core-free-icons/WorkflowSquare01Icon';
import Wrench01Icon from '@hugeicons/core-free-icons/Wrench01Icon';
import ZapIcon from '@hugeicons/core-free-icons/ZapIcon';

export interface LucideProps extends Partial<SVGProps<SVGSVGElement>> {
  size?: string | number;
  absoluteStrokeWidth?: boolean;
  /** Accepted for Lucide compatibility; coerced to number when possible. */
  strokeWidth?: number | string;
}

export type LucideIcon = ForwardRefExoticComponent<
  Omit<LucideProps, 'ref'> & RefAttributes<SVGSVGElement>
>;

function createIcon(icon: IconSvgElement, displayName: string): LucideIcon {
  const Comp = forwardRef<SVGSVGElement, LucideProps>(function HugeIcon(
    {
      color = 'currentColor',
      size = 24,
      strokeWidth = 1.5,
      absoluteStrokeWidth,
      className,
      ...rest
    },
    ref,
  ) {
    const numericStroke =
      typeof strokeWidth === 'number'
        ? strokeWidth
        : Number.parseFloat(String(strokeWidth));
    const numericSize =
      typeof size === 'number' ? size : Number.parseFloat(String(size));
    const resolvedStrokeWidth = Number.isFinite(numericStroke)
      ? (absoluteStrokeWidth && Number.isFinite(numericSize) && numericSize > 0
          ? (numericStroke * 24) / numericSize
          : numericStroke)
      : 1.5;
    const scaledSize =
      typeof size === 'number' ? `${Number((size / 16).toFixed(4))}rem` : size;

    return (
      <HugeiconsIcon
        ref={ref}
        icon={icon}
        color={color}
        size={scaledSize}
        strokeWidth={resolvedStrokeWidth}
        absoluteStrokeWidth={false}
        className={className}
        {...rest}
      />
    );
  });
  Comp.displayName = displayName;
  return Comp;
}

export const Activity = createIcon(Activity01Icon, 'Activity');
export const Discord = createIcon(DiscordIcon, 'Discord');
export const Slack = createIcon(SlackIcon, 'Slack');
export const Telegram = createIcon(TelegramIcon, 'Telegram');
export const Wechat = createIcon(WechatIcon, 'Wechat');
export const AlertCircle = createIcon(AlertCircleIcon, 'AlertCircle');
export const AlertTriangle = createIcon(Alert02Icon, 'AlertTriangle');
export const AppWindow = createIcon(AppWindowIcon, 'AppWindow');
export const Archive = createIcon(Archive01Icon, 'Archive');
export const ArchiveRestore = createIcon(ArchiveRestoreIcon, 'ArchiveRestore');
export const ArrowLeft = createIcon(ArrowLeft01Icon, 'ArrowLeft');
export const ArrowRight = createIcon(ArrowRight01Icon, 'ArrowRight');
export const ArrowUp = createIcon(ArrowUp01Icon, 'ArrowUp');
export const BadgeAlert = createIcon(BadgeAlertIcon, 'BadgeAlert');
export const BarChart3 = createIcon(BarChartIcon, 'BarChart3');
export const Bell = createIcon(Notification01Icon, 'Bell');
export const BellRing = createIcon(Notification03Icon, 'BellRing');
export const BookOpen = createIcon(BookOpen01Icon, 'BookOpen');
export const BookTemplate = createIcon(Book01Icon, 'BookTemplate');
export const Bot = createIcon(Robot01Icon, 'Bot');
export const Box = createIcon(PackageIcon, 'Box');
export const Brain = createIcon(BrainIcon, 'Brain');
export const Bug = createIcon(Bug01Icon, 'Bug');
export const Building2 = createIcon(Building02Icon, 'Building2');
export const Check = createIcon(Tick02Icon, 'Check');
export const CheckCircle2 = createIcon(CheckmarkCircle02Icon, 'CheckCircle2');
export const ChevronDown = createIcon(ArrowDown01Icon, 'ChevronDown');
export const ChevronLeft = createIcon(ArrowLeft01Icon, 'ChevronLeft');
export const ChevronRight = createIcon(ArrowRight01Icon, 'ChevronRight');
export const ChevronUp = createIcon(ArrowUp01Icon, 'ChevronUp');
export const ChevronsUp = createIcon(ArrowUpDoubleIcon, 'ChevronsUp');
export const ChevronsUpDown = createIcon(ArrowUpDownIcon, 'ChevronsUpDown');
export const Circle = createIcon(CircleIcon, 'Circle');
export const CircleAlert = createIcon(AlertCircleIcon, 'CircleAlert');
export const ClipboardCheck = createIcon(ClipboardCheckIcon, 'ClipboardCheck');
export const ClipboardList = createIcon(ClipboardIcon, 'ClipboardList');
export const Clock = createIcon(Clock01Icon, 'Clock');
export const Code = createIcon(SourceCodeIcon, 'Code');
export const Code2 = createIcon(SourceCodeCircleIcon, 'Code2');
export const Columns2 = createIcon(LayoutTwoColumnIcon, 'Columns2');
export const Command = createIcon(CommandIcon, 'Command');
export const Copy = createIcon(Copy01Icon, 'Copy');
export const DollarSign = createIcon(Dollar01Icon, 'DollarSign');
export const Download = createIcon(Download01Icon, 'Download');
export const Edit2 = createIcon(Edit02Icon, 'Edit2');
export const ExternalLink = createIcon(LinkSquare02Icon, 'ExternalLink');
export const Eye = createIcon(ViewIcon, 'Eye');
export const File = createIcon(File01Icon, 'File');
export const FileCheck2 = createIcon(FileCheckIcon, 'FileCheck2');
export const FileCode = createIcon(FileCodeIcon, 'FileCode');
export const FileDiff = createIcon(GitCompareIcon, 'FileDiff');
export const FileImage = createIcon(FileImageIcon, 'FileImage');
export const FileJson = createIcon(FileScriptIcon, 'FileJson');
export const FilePenLine = createIcon(FileEditIcon, 'FilePenLine');
export const FileSpreadsheet = createIcon(FileSpreadsheetIcon, 'FileSpreadsheet');
export const FileText = createIcon(File02Icon, 'FileText');
export const Files = createIcon(Files01Icon, 'Files');
export const Flame = createIcon(FireIcon, 'Flame');
export const FlaskConical = createIcon(TestTube01Icon, 'FlaskConical');
export const FolderClosed = createIcon(Folder01Icon, 'FolderClosed');
export const FolderOpen = createIcon(FolderOpenIcon, 'FolderOpen');
export const FolderSearch = createIcon(FolderSearchIcon, 'FolderSearch');
export const FolderTree = createIcon(FolderTreeIcon, 'FolderTree');
export const Gauge = createIcon(DashboardSpeed01Icon, 'Gauge');
export const Gem = createIcon(DiamondIcon, 'Gem');
export const GitBranch = createIcon(GitBranchIcon, 'GitBranch');
export const GitFork = createIcon(GitForkIcon, 'GitFork');
export const GitPullRequest = createIcon(GitPullRequestIcon, 'GitPullRequest');
export const Globe = createIcon(Globe02Icon, 'Globe');
export const Globe2 = createIcon(Globe02Icon, 'Globe2');
export const Hash = createIcon(HashtagIcon, 'Hash');
export const HeartPulse = createIcon(HeartCheckIcon, 'HeartPulse');
export const History = createIcon(Clock04Icon, 'History');
export const Home = createIcon(Home01Icon, 'Home');
export const Image = createIcon(Image01Icon, 'Image');
export const ImageIcon = createIcon(Image01Icon, 'ImageIcon');
export const Info = createIcon(InformationCircleIcon, 'Info');
export const Key = createIcon(Key01Icon, 'Key');
export const KeyRound = createIcon(Key01Icon, 'KeyRound');
export const Layers3 = createIcon(Layers01Icon, 'Layers3');
export const LayoutGrid = createIcon(GridViewIcon, 'LayoutGrid');
export const LifeBuoy = createIcon(HelpCircleIcon, 'LifeBuoy');
export const Lightbulb = createIcon(Idea01Icon, 'Lightbulb');
export const Link = createIcon(Link01Icon, 'Link');
export const Link2 = createIcon(Link02Icon, 'Link2');
export const List = createIcon(LeftToRightListBulletIcon, 'List');
export const ListChecks = createIcon(CheckListIcon, 'ListChecks');
export const Loader2 = createIcon(Loading03Icon, 'Loader2');
export const LoaderCircle = createIcon(Loading03Icon, 'LoaderCircle');
export const Lock = createIcon(SquareLock01Icon, 'Lock');
export const Maximize2 = createIcon(Maximize01Icon, 'Maximize2');
export const Mail = createIcon(Mail01Icon, 'Mail');
export const MessageCircle = createIcon(Message01Icon, 'MessageCircle');
export const MessageCircleMore = createIcon(MessageMultiple01Icon, 'MessageCircleMore');
export const MessageSquare = createIcon(Message02Icon, 'MessageSquare');
export const MessageSquareQuote = createIcon(QuoteDownIcon, 'MessageSquareQuote');
export const MessageSquareWarning = createIcon(MessageBlockedIcon, 'MessageSquareWarning');
export const Minimize2 = createIcon(Minimize01Icon, 'Minimize2');
export const Minus = createIcon(MinusSignIcon, 'Minus');
export const Monitor = createIcon(ComputerIcon, 'Monitor');
export const MonitorSmartphone = createIcon(ComputerPhoneSyncIcon, 'MonitorSmartphone');
export const Moon = createIcon(Moon02Icon, 'Moon');
export const MoreHorizontal = createIcon(MoreHorizontalIcon, 'MoreHorizontal');
export const Newspaper = createIcon(NewsIcon, 'Newspaper');
export const Package = createIcon(PackageIcon, 'Package');
export const PackageCheck = createIcon(PackageDeliveredIcon, 'PackageCheck');
export const Palette = createIcon(PaintBoardIcon, 'Palette');
export const PanelLeft = createIcon(SidebarLeft01Icon, 'PanelLeft');
export const PanelRightClose = createIcon(SidebarRight01Icon, 'PanelRightClose');
export const PanelRightOpen = createIcon(SidebarRight01Icon, 'PanelRightOpen');
export const PanelTopClose = createIcon(PanelBottomCloseIcon, 'PanelTopClose');
export const Paperclip = createIcon(AttachmentIcon, 'Paperclip');
export const Pause = createIcon(PauseIcon, 'Pause');
export const PenLine = createIcon(PencilEdit02Icon, 'PenLine');
export const Pencil = createIcon(PencilEdit01Icon, 'Pencil');
export const Pin = createIcon(PinIcon, 'Pin');
export const Play = createIcon(PlayIcon, 'Play');
export const Plug = createIcon(Plug01Icon, 'Plug');
export const Plus = createIcon(PlusSignIcon, 'Plus');
export const PlusSquare = createIcon(PlusSignSquareIcon, 'PlusSquare');
export const QrCode = createIcon(QrCodeIcon, 'QrCode');
export const Radio = createIcon(RadioIcon, 'Radio');
export const RefreshCw = createIcon(RefreshIcon, 'RefreshCw');
export const Rocket = createIcon(Rocket01Icon, 'Rocket');
export const RotateCcw = createIcon(RotateLeft01Icon, 'RotateCcw');
export const Undo2 = createIcon(Undo02Icon, 'Undo2');
export const RotateCw = createIcon(RotateRight01Icon, 'RotateCw');
export const Route = createIcon(Route01Icon, 'Route');
export const Router = createIcon(Router01Icon, 'Router');
export const Save = createIcon(FloppyDiskIcon, 'Save');
export const Scissors = createIcon(ScissorIcon, 'Scissors');
export const ScrollText = createIcon(ScrollIcon, 'ScrollText');
export const Search = createIcon(Search01Icon, 'Search');
export const Send = createIcon(SentIcon, 'Send');
export const ServerCog = createIcon(ServerStack01Icon, 'ServerCog');
export const Settings = createIcon(Settings01Icon, 'Settings');
export const Settings2 = createIcon(Settings02Icon, 'Settings2');
export const Share2 = createIcon(Share01Icon, 'Share2');
export const Shield = createIcon(Shield01Icon, 'Shield');
export const ShieldAlert = createIcon(SecurityWarningIcon, 'ShieldAlert');
export const ShieldBan = createIcon(ShieldBanIcon, 'ShieldBan');
export const ShieldCheck = createIcon(SecurityCheckIcon, 'ShieldCheck');
export const ShieldOff = createIcon(SecurityBlockIcon, 'ShieldOff');
export const Sparkles = createIcon(SparklesIcon, 'Sparkles');
export const Square = createIcon(SquareIcon, 'Square');
export const SquareArrowOutUpRight = createIcon(LinkSquare01Icon, 'SquareArrowOutUpRight');
export const SquarePen = createIcon(Edit02Icon, 'SquarePen');
export const SquareTerminal = createIcon(TerminalIcon, 'SquareTerminal');
export const Star = createIcon(StarIcon, 'Star');
export const Sun = createIcon(Sun01Icon, 'Sun');
export const Target = createIcon(Target01Icon, 'Target');
export const Terminal = createIcon(TerminalIcon, 'Terminal');
export const TerminalSquare = createIcon(TerminalIcon, 'TerminalSquare');
export const Timer = createIcon(Timer01Icon, 'Timer');
export const Trash2 = createIcon(Delete02Icon, 'Trash2');
export const TrendingDown = createIcon(TradeDownIcon, 'TrendingDown');
export const TrendingUp = createIcon(TradeUpIcon, 'TrendingUp');
export const UserRound = createIcon(UserCircleIcon, 'UserRound');
export const Users = createIcon(UserGroupIcon, 'Users');
export const Workflow = createIcon(WorkflowSquare01Icon, 'Workflow');
export const Wrench = createIcon(Wrench01Icon, 'Wrench');
export const X = createIcon(Cancel01Icon, 'X');
export const XCircle = createIcon(CancelCircleIcon, 'XCircle');
export const Zap = createIcon(ZapIcon, 'Zap');
