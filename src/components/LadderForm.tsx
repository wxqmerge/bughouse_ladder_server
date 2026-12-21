import React, { useState, useEffect, useRef, useMemo } from "react";
import type {
  PlayerData,
  ValidationResult,
  MatchData,
  PlayerMatchResult,
} from "../../shared/types";
import {
  processGameResults,
  calculateRatings,
  repopulateGameResults,
  updatePlayerGameData,
} from "../../shared/utils/hashUtils";
import { processNewDayTransformations, isMiniGameTitle, titleToFileName, getNextTitle, SHORTCUT_TO_TITLE, LADDER_COLORS, compareByPseudoRating, formatRatingForExport, getValidationErrorMessage } from "../../shared/utils/constants";
import { MINI_GAME_FILES, DEFAULT_GAME_RESULTS } from "../../shared/types";
import { dataService, DataServiceMode } from "../services/dataService";
import { miniGamesHaveResults, saveMiniGameCacheSync } from "../services/miniGameLocalStorage";
import ErrorDialog from "./ErrorDialog";
import AddPlayerDialog from "./AddPlayerDialog";
import { BulkPasteDialog } from "./BulkPasteDialog";
import PrintLabelsDialog, { type PrintLabelsConfig } from "./PrintLabelsDialog";
import LabelsPrintView from "./LabelsPrintView";
import MenuBar from "./MenuBar";
import MobileMenu from "./MobileMenu";
import { Menu as MenuIcon, Server } from "lucide-react";
import { shouldLog, debugClick, debugInput } from "../utils/debug";
import { useTooltips } from "../hooks/useTooltips";
import { getVersionString, isServerDownMode, getProgramMode, testServerConnection, isValidServerUrl, extractProjectNameFromPath } from "../utils/mode";
import { log } from "../utils/log";
import { gatedFetch, apiKeyHeaders } from "../utils/requestGate";
import { fetchHealth } from "../utils/healthCheck";
import { downloadBlob } from "../utils/downloadBlob";
import { getFontSize, getScaledPadding, getScaledGap } from "../utils/getFontSize";
import { startCapture, stopCapture, capture, captureError, saveLogToFile, showErrorWithLog } from "../utils/loadLog";
import { showConfirmDialog, showAlertDialog } from "../utils/confirmDialog";
import { useIntervalCheck } from "../utils/useIntervalCheck";

import { deduplicatePlayers, lockAndDeduplicate } from "../../shared/utils/dedupUtils";
import { detectDuplicateRanks, detectMissingRanks } from "../../shared/utils/rankValidation";
import { validatePlayersAgainstClubLadder, validatePlayersNamesOnly } from "../../shared/utils/sanityCheck";
import { parsePlayerLine, parseTabContent, detectTabFormat } from "../../shared/utils/tabUtils";
import { isTrophyReport, isValidLadderHeader } from "../../shared/utils/trophyFileGuard";
import { isValidGameResult } from "../../shared/utils/trophyGeneration";
import { loadUserSettings, saveUserSettings, saveLastWorkingConfig, normalizeServerUrl } from "../services/userSettingsStorage";
import {
  getKeyPrefix,
  startBatch,
  endBatch,
  isInBatch,
  clearAllSaveStatus,
  isCellSaved,
  markCellAsSaved,
  markLocalChanges,
  clearLocalChangesFlag,
    clearPendingDeletes,
  getPendingDeletes,
  addDelta,
  tryAcquireAdminLock,
  forceAcquireAdminLock,
  releaseAdminLock,
  getAdminLockInfo,
  getClientId,
  getServerUrl,
  isAdminMode,
  setAdminMode,
  clearAdminMode,
  getPendingNewDay,
  clearPendingNewDay,
  clearSettings,
  getLocalPlayers,
  removeAllKeysWithPrefix,
  checkWritePermission
} from "../services/storageService";
import {
  savePlayers,
  getSettings,
  getProjectName,
  setProjectName as setProjectNameStorage,
  getZoomLevel,
  setZoomLevel as setZoomLevelStorage,
} from "../services/storageService";
import RestoreBackupDialog from "./RestoreBackupDialog";
import ApiKeyDialog from "./ApiKeyDialog";
import PreviewDialog from "./PreviewDialog";
import DeleteHiddenPlayerDialog from "./DeleteHiddenPlayerDialog";
import "../css/index.css";

export const loadSampleData = () => {
  const ranks = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14];

  const firstNames = [
    "John",
    "Jane",
    "Robert",
    "Emily",
    "Michael",
    "Sarah",
    "David",
    "Lisa",
    "James",
    "Anna",
    "Thomas",
    "Maria",
    "Daniel",
    "Jennifer",
  ];

  const lastNames = [
    "Johnson",
    "Smith",
    "Williams",
    "Brown",
    "Davis",
    "Garcia",
    "Miller",
    "Wilson",
    "Moore",
    "Taylor",
    "Anderson",
    "Thomas",
    "Jackson",
    "White",
  ];

  const groupCodes = ["A1", "B", "C", "D", "E", ""];

  // Fixed permutation for consistent sample data
  const shuffledRanks = [7, 2, 14, 5, 10, 1, 13, 8, 3, 12, 6, 11, 4, 9];

  const pseudoRandom = (seed: number) => {
    const x = Math.sin(seed) * 10000;
    return x - Math.floor(x);
  };

  const getRandomRank = (
    min: number,
    max: number,
    excluded: number[],
    seed: number,
  ) => {
    const candidates = [];
    for (let i = min; i <= max; i++) {
      if (!excluded.includes(i)) candidates.push(i);
    }
    if (candidates.length === 0) return 1;
    const idx = Math.floor(pseudoRandom(seed) * candidates.length);
    return candidates[idx];
  };

  return ranks.map((rank: number) => {
    const index = shuffledRanks.indexOf(rank);
    const pseudoRandom2 = (seed: number) => pseudoRandom(seed + index * 100);

    // Random number of games (2-5 rounds)
    const numGames = 2 + Math.floor(pseudoRandom2(index * 10) * 4);
    const gameResults: (string | null)[] = [...DEFAULT_GAME_RESULTS];

    const excluded: number[] = [];

    for (let i = 0; i < numGames; i++) {
      // Randomly choose 2-player or 4-player game
      const is4Player = pseudoRandom2(index * 10 + i * 3) > 0.5;

      // Generate opponent ranks (avoid duplicates)
      const opp1 = getRandomRank(1, 14, excluded, index * 10 + i * 5);
      excluded.push(opp1);

      if (is4Player) {
        // 4-player: need 3 more opponents (players 2, 3, 4)
        const opp2 = getRandomRank(1, 14, excluded, index * 10 + i * 7);
        excluded.push(opp2);

        const opp3 = getRandomRank(1, 14, excluded, index * 10 + i * 9);
        excluded.push(opp3);

        const opp4 = getRandomRank(1, 14, excluded, index * 10 + i * 10);
        excluded.push(opp4);

        // Generate result (W, L, or D) for each pair
        // Format: opp1:opp2Wopp3:opp4 (first pair vs second pair)
        const result1 = ["W", "L", "D"][
          Math.floor(pseudoRandom2(index * 10 + i * 11) * 3)
        ];
        const result2 = ["W", "L", "D"][
          Math.floor(pseudoRandom2(index * 10 + i * 13) * 3)
        ];

        gameResults[i] = `${opp1}:${opp2}${result1}${result2}${opp3}:${opp4}`;
      } else {
        const opp2 = getRandomRank(1, 14, excluded, index * 10 + i * 7);
        excluded.push(opp2);

        // Generate result
        const result = ["W", "L", "D"][
          Math.floor(pseudoRandom2(index * 10 + i * 11) * 3)
        ];
        gameResults[i] = `${opp1}${result}${opp2}`;
      }
    }

    return {
      rank,
      group: groupCodes[index % groupCodes.length],
      lastName: lastNames[index],
      firstName: firstNames[index],
      rating: 1000 + Math.floor(pseudoRandom2(index * 17) * 400),
      nRating: 1000 + Math.floor(pseudoRandom2(index * 31) * 400),
      trophyEligible: true,
      grade: `${(index % 7) + 1}th`,
      num_games: numGames,
      attendance: numGames,
      info: "",
      phone: "",
      school: "",
      room: "",
      gameResults,
    };
  });
};

interface LadderFormProps {
  setShowSettings?: (show: boolean) => void;
  triggerWalkthrough?: boolean;
  setTriggerWalkthrough?: (show: boolean) => void;
  onSetRecalculateRef?: (ref: () => void) => void;
  onSetRefreshPlayersRef?: (ref: () => void) => void;
  onAdminChange?: (isAdmin: boolean) => void;
  onSetToggleAdmin?: (toggle: () => Promise<void>) => void;
  showServerDownBlocking?: boolean;
  onDismissServerDown?: () => void;
  versionMismatch?: boolean;
  setVersionMismatch?: (v: boolean) => void;
  onTitleSwitch?: (newTitle: string) => Promise<boolean>;
  onTournamentActiveChange?: (active: boolean) => void;
  testMode?: boolean;
  setTestMode?: (value: boolean) => void;
}

export default function LadderForm({
  setShowSettings,
  triggerWalkthrough,
  setTriggerWalkthrough,
  onSetRecalculateRef,
  onSetRefreshPlayersRef,
  onAdminChange,
  onSetToggleAdmin,
  showServerDownBlocking = false,
  onDismissServerDown,
  versionMismatch = false,
  setVersionMismatch,
  onTitleSwitch,
  onTournamentActiveChange,
  testMode: testModeProp,
  setTestMode: _setTestModeProp,
}: LadderFormProps = {}) {
  const { title: tt } = useTooltips();
  const [players, setPlayers] = useState<PlayerData[]>([]);
  const [miniGamesHaveResultsFlag, setMiniGamesHaveResultsFlag] = useState(false);
  const [zoomLevel, setZoomLevel] = useState<
    "50%" | "70%" | "100%" | "140%" | "200%"
  >("100%");
  const [showRoundRobin, setShowRoundRobin] = useState(false);
  const [hideHiddenPlayers, setHideHiddenPlayers] = useState(true);
 const [isAdmin, setIsAdmin] = useState(() => {
    try {
      const serverUrl = getServerUrl();
      if (serverUrl) {
        console.debug('[INIT] Server configured, not restoring admin mode from localStorage');
        return false;
      }
      return isAdminMode();
    } catch {
      return false;
    }
  });
  const [showOverrideDialog, setShowOverrideDialog] = useState(false);
  useEffect(() => {
    localStorage.setItem('testMode', String(testModeProp ?? false));
  }, [testModeProp]);
  const [overrideLockHolder, setOverrideLockHolder] = useState<string | null>(null);
  const [overrideTimeout, setOverrideTimeout] = useState<number>(0);
  const [showVersionWarningDialog, setShowVersionWarningDialog] = useState(false);
  const [serverVersion, setServerVersion] = useState<string>('');
  const [writeErrors, setWriteErrors] = useState<{ count: number; message: string } | null>(null);
  const [writePermission, setWritePermission] = useState(() => {
    try { const s = loadUserSettings(); return !s.server || !!(s.apiKey && s.apiKey.trim()); } catch { return true; }
  });
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [availableMiniGames, setAvailableMiniGames] = useState<string[]>([]);
  const [sortBy, setSortBy] = useState<
    "rank" | "nRating" | "rating" | "byLastName" | "byFirstName" | null
  >(null);
  const [projectName, setProjectName] = useState<string>(
    "Bughouse Chess Ladder",
  );
  const [lastFile, setLastFile] = useState<File | null>(null);
  const [emptyPlayerRow, setEmptyPlayerRow] = useState<{
    firstName: string;
    lastName: string;
    group: string;
    rating: number;
    nRating: number;
    trophyEligible: boolean;
    grade: string;
    num_games: number;
    attendance: number;
    phone: string;
    info: string;
    school: string;
    room: string;
    gameResults: (string | null)[];
  }>({
    firstName: "",
    lastName: "",
    group: "",
    rating: 0,
    nRating: 0,
    trophyEligible: true,
    grade: "",
    num_games: 0,
    attendance: 0,
    phone: "",
    info: "",
    school: "",
    room: "",
    gameResults: [...DEFAULT_GAME_RESULTS],
  });
  const emptyPlayerRowRef = useRef(emptyPlayerRow);
  emptyPlayerRowRef.current = emptyPlayerRow;
  const [currentError, setCurrentError] = useState<ValidationResult | null>(
    null,
  );
  const [isRecalculating, setIsRecalculating] = useState(false);
  const [isWalkthrough, setIsWalkthrough] = useState(false);
  const [walkthroughErrors, setWalkthroughErrors] = useState<
    ValidationResult[]
  >([]);
  const [walkthroughIndex, setWalkthroughIndex] = useState<number>(0);
  const [pendingPlayers, setPendingPlayers] = useState<PlayerData[] | null>(
    null,
  );
  const [pendingMatches, setPendingMatches] = useState<any[] | null>(null);
  const [pendingPlayerResultsByMatch, setPendingPlayerResultsByMatch] =
    useState<Map<string, PlayerMatchResult[]> | null>(null);

  const [entryCell, setEntryCell] = useState<{
    playerRank: number;
    round: number;
  } | null>(null);
  const [tempGameResult, setTempGameResult] = useState<{
    playerRank: number;
    round: number;
    resultString: string;
    parsedPlayer1Rank: number;
    parsedPlayer2Rank: number;
  } | null>(null);
  const [isAddPlayerDialogOpen, setIsAddPlayerDialogOpen] = useState(false);
  const [addPlayerSuggestedRank, setAddPlayerSuggestedRank] = useState<number | undefined>(undefined);
  const [showBulkPasteDialog, setShowBulkPasteDialog] = useState(false);
  const [showRestoreBackupDialog, setShowRestoreBackupDialog] = useState(false);
  const [showApiKeyDialog, setShowApiKeyDialog] = useState(false);
  const [showPrintLabelsDialog, setShowPrintLabelsDialog] = useState(false);
  const [printLabelsConfig, setPrintLabelsConfig] = useState<PrintLabelsConfig | null>(null);
  const [printLabelsDefault, setPrintLabelsDefault] = useState<{ labelsPerPage: 20 | 30 }>({ labelsPerPage: 20 });
  const [pendingImport, setPendingImport] = useState<{
    players: PlayerData[];
    filename: string;
    playerCount: number;
    totalRoundsFilled: number;
    totalGamesPlayed: number;
    file: File;
  } | null>(null);
  const [pendingRestore, setPendingRestore] = useState<{
    players: PlayerData[];
    backupFilename: string;
  } | null>(null);
  const [currentMode, setCurrentMode] = useState<'local' | 'server_down' | 'server'>('local');
  const [debugLevel, setDebugLevel] = useState(5);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  // Enter Games mode state
  const [, setEnterGamesError] = useState<ValidationResult | null>(null);
  const [isEnterGamesMode, setIsEnterGamesMode] = useState(false);
  const [isEnterGamesOverride, setIsEnterGamesOverride] = useState(false);
  const [isTeleporting, setIsTeleporting] = useState(false);
  // Splash screen server configuration state — initialized synchronously from localStorage
  // so the first render has the correct values (avoids hidden Admin Mode button on startup)
  const initialUserSettings = (() => { try { return loadUserSettings(); } catch { return { server: '', apiKey: '' }; } })();
  const [splashServerUrl, setSplashServerUrl] = useState(initialUserSettings.server ? (normalizeServerUrl(initialUserSettings.server) || '') : '');
  const [splashApiKey, setSplashApiKey] = useState(initialUserSettings.apiKey || '');
  const [, setHadExistingUserSettings] = useState(false);
  const [hasLocalPlayerData, setHasLocalPlayerData] = useState(false);
  const [isRetryingConnection, setIsRetryingConnection] = useState(false);
  const [retryErrorMessage, setRetryErrorMessage] = useState<string | null>(null);
  const [showDeleteHiddenDialog, setShowDeleteHiddenDialog] = useState(false);
  const [hiddenPlayersToDelete, setHiddenPlayersToDelete] = useState<PlayerData[]>([]);
  const [currentDeleteIndex, setCurrentDeleteIndex] = useState(0);
  const [deleteAllPlayers, setDeleteAllPlayers] = useState(false);
  const [rankLoadErrors, setRankLoadErrors] = useState<string[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const latestPendingPlayersRef = useRef<PlayerData[] | null>(null);
  const playersRef = useRef<PlayerData[]>(players);
  const initializingRef = useRef(false);
  const prevSplashServerUrlRef = useRef('');
  const prevLastFileRef = useRef<File | null>(null);
  const debouncedSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const debouncedClearTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const debouncedGameSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingPlayerUpdate = useRef<{ rank: number; originalLastName: string; originalFirstName: string; updates: Record<string, unknown> } | null>(null);
  const lastRefreshHash = useRef<string | null>(null);
  const hiddenPlayersToDeleteRef = useRef<PlayerData[]>([]);
  const currentDeleteIndexRef = useRef(0);

  // Keep playersRef in sync with players state for use in async closures
  useEffect(() => {
    playersRef.current = players;
  }, [players]);

  useEffect(() => {
    hiddenPlayersToDeleteRef.current = hiddenPlayersToDelete;
  }, [hiddenPlayersToDelete]);

  useEffect(() => {
    currentDeleteIndexRef.current = currentDeleteIndex;
  }, [currentDeleteIndex]);

  // Re-apply active sort whenever players data changes (e.g., after server pull)
  useEffect(() => {
    if (!sortBy || players.length === 0) return;

    const sorted = [...players].sort(getSortComparator(sortBy));

    // Only update if the sort order actually changed (compare by unique rank)
    const orderChanged = sorted.some((p, i) => p.rank !== players[i].rank);
    if (!orderChanged) return;

    const withResults = sorted.map((player) => ({
      ...player,
      gameResults: player.gameResults || [...DEFAULT_GAME_RESULTS],
    }));

    setPlayers(withResults);
  }, [players, sortBy]);

  // Performance: measure React render time after players state changes
  useEffect(() => {
    if (players.length === 0) return;
    const renderStart = performance.now();
    // Measure is approximate since we can't hook into the actual paint,
    // but this gives us the time from state commit to next microtask
    requestAnimationFrame(() => {
      const renderMs = performance.now() - renderStart;
      if (renderMs > 16) {
        console.debug(`[PERF RENDER] ${players.length} players × 31 rounds rendered in ${renderMs.toFixed(1)}ms`);
      }
    });
  }, [players]);

  // Save pending data to localStorage before page unload to prevent data loss
  useEffect(() => {
    const handleBeforeUnload = (_e: BeforeUnloadEvent) => {
      if (players.length === 0) return;
      try {
        // Synchronous save to localStorage — this is the only reliable way
        // to persist data before the page unloads
        const miniGameFile = dataService.getMiniGameFile();
        if (miniGameFile) {
          // Mini-game mode: persist to the MINI-GAME cache key. The old code
          // wrote mini-game players (mini identities) into ladder_players,
          // polluting the club cache on every unload.
          saveMiniGameCacheSync(miniGameFile, players);
          return;
        }
        const key = getKeyPrefix() + 'ladder_players';
        localStorage.setItem(key, JSON.stringify(players));
      } catch {
        // localStorage may be full or unavailable — silently fail
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [players]);

  useEffect(() => {
    if (triggerWalkthrough && setTriggerWalkthrough) {
      setTriggerWalkthrough(false);
      setIsWalkthrough(true);
      // Reset isRecalculating when starting walkthrough
      setIsRecalculating(false);
      setWalkthroughIndex(0);
      // Set entryCell to first non-blank cell for highlighting
      const cells = getNonBlankCells();
      if (cells.length > 0) {
        setEntryCell({
          playerRank: cells[0].playerRank,
          round: cells[0].round,
        });
      }
    }
  }, [triggerWalkthrough, setTriggerWalkthrough]);

  // Initialize splash screen state from sessionStorage, localStorage, or pathname auto-detection
  useEffect(() => {
    try {
      // Check for pending remote file load
      const pendingFileLoad = sessionStorage.getItem('pendingFileLoad');
      if (pendingFileLoad === 'true') {
        const encodedContent = sessionStorage.getItem('pendingFileContent');
        const fileName = sessionStorage.getItem('pendingFileName') || 'ladder';
        
        if (encodedContent) {
          const bytes = atob(encodedContent).split('').map(c => c.charCodeAt(0));
          const text = new TextDecoder().decode(new Uint8Array(bytes));
          const blob = new Blob([text], { type: 'text/tab-separated-values' });
          const file = new File([blob], fileName, { type: 'text/tab-separated-values' });
          
          sessionStorage.removeItem('pendingFileLoad');
          sessionStorage.removeItem('pendingFileContent');
          sessionStorage.removeItem('pendingFileName');
          
          setLastFile(file);
          loadPlayers(file);
          return;
        }
      }
      
      // Priority 1: Check sessionStorage for auto-detected URL (from App.tsx determineMode)
      const autoDetectedUrl = sessionStorage.getItem('autoDetectedServerUrl');
      if (autoDetectedUrl) {
        const normalized = normalizeServerUrl(autoDetectedUrl);
        if (normalized && isValidServerUrl(normalized)) {
          setSplashServerUrl(normalized);
        }
        const userSettings = loadUserSettings();
        if (userSettings.apiKey && userSettings.apiKey.trim()) {
          setSplashApiKey(userSettings.apiKey);
        }
        setHadExistingUserSettings(false);
        sessionStorage.removeItem('autoDetectedServerUrl');
        return;
      }
      
      // Priority 2: Synchronous subdomain detection from pathname (no fetch needed)
      const pathname = window.location.pathname;
      const hostname = window.location.hostname;
      const subdomainMatch = extractProjectNameFromPath(pathname);
      if (subdomainMatch) {
        const projectName = subdomainMatch;
        const candidateUrl = `https://${projectName}.${hostname}`;
        const normalized = normalizeServerUrl(candidateUrl);
        if (normalized && isValidServerUrl(normalized)) {
          setSplashServerUrl(normalized);
        }
        const userSettings = loadUserSettings();
        if (userSettings.apiKey && userSettings.apiKey.trim()) {
          setSplashApiKey(userSettings.apiKey);
        }
        setHadExistingUserSettings(false);
        return;
      }
      
      // Priority 3: Check localStorage for saved server settings
      const userSettings = loadUserSettings();
      if (userSettings.server && userSettings.server.trim()) {
        const normalized = normalizeServerUrl(userSettings.server);
        if (normalized && isValidServerUrl(normalized)) {
          setSplashServerUrl(normalized);
        }
        setSplashApiKey(userSettings.apiKey || '');
        setHadExistingUserSettings(true);
      } else {
        setSplashServerUrl('');
      }
      
      // Check for local player data
      const localPlayers = getLocalPlayers();
      setHasLocalPlayerData(localPlayers.length > 0);
    } catch (error) {
      console.error('Failed to load localStorage for splash:', error);
    }
  }, []);

  // Re-acquire admin lock on init (if previously in admin mode)
  useEffect(() => {
    if (!isAdmin) return;
    
    const serverUrl = getServerUrl();
    if (!serverUrl) {
      // Local mode - already in admin mode, no lock needed
      return;
    }
    
    // Server mode - try to re-acquire the lock
    const reacquireAdminLock = async () => {
      try {
        const acquired = await tryAcquireAdminLock();
        if (!acquired) {
          // Check if another user holds the lock
          const lockInfo = await getAdminLockInfo();
          if (lockInfo.serverReachable === false) {
            // Server unreachable - fall back to user mode
            console.warn('[ADMIN_LOCK] Server unreachable, falling back to user mode');
            setIsAdmin(false);
            return;
          }
          
          if (lockInfo.locked && lockInfo.holderId !== getClientId()) {
            // Another user holds it - show override dialog
            setOverrideLockHolder(lockInfo.holderName || "Another user");
            setOverrideTimeout(Math.ceil((lockInfo.expiresAt! - Date.now()) / 1000));
            setShowOverrideDialog(true);
          } else {
            // Lock expired or no lock held - fall back to user mode
            console.warn('[ADMIN_LOCK] Could not re-acquire lock, falling back to user mode');
            setIsAdmin(false);
          }
        }
      } catch (err) {
        console.error('[ADMIN_LOCK] Failed to re-acquire lock:', err);
        setIsAdmin(false);
      }
    };
    
    reacquireAdminLock();
  }, []); // Run once on init

  // Track mode changes for UI updates
  const mode = useIntervalCheck(() => {
    const m = getProgramMode();
    return m === 'local' || m === 'server_down' ? m : 'server';
  }, 10000);

  useEffect(() => {
    setCurrentMode(mode);
  }, [mode]);

  // Check write permissions on mount and when mode changes (auto-detect may update server URL)
  useEffect(() => {
    const checkPermissions = async () => {
      const canWrite = await checkWritePermission();
      setWritePermission(canWrite);
    };
    checkPermissions();
  }, [mode]);

  // Admin lock: Release lock on unmount when exiting admin mode
  useEffect(() => {
    return () => {
      if (isAdmin) {
        releaseAdminLock().catch(err => console.error('[ADMIN_LOCK] Failed to release lock:', err));
      }
    };
  }, [isAdmin]);

  // Notify parent of admin state changes
  useEffect(() => {
    onAdminChange?.(isAdmin);
  }, [isAdmin, onAdminChange]);

  // Persist admin mode to localStorage
    useEffect(() => {
      setAdminMode(isAdmin);
    }, [isAdmin]);

  // Override dialog: Timer countdown
  useEffect(() => {
    if (!showOverrideDialog || overrideTimeout <= 0) return;
    
    const timer = setInterval(() => {
      setOverrideTimeout(prev => {
        if (prev <= 1) {
          clearInterval(timer);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    
    return () => clearInterval(timer);
  }, [showOverrideDialog, overrideTimeout]);

  // VB6 Line: 894 - Initialize with storage data or sample data
    useEffect(() => {
      const initializeData = async () => {
        // Reset guard when dependencies change (e.g. URL config update)
        if (splashServerUrl !== prevSplashServerUrlRef.current || lastFile !== prevLastFileRef.current) {
          initializingRef.current = false;
        }
        if (initializingRef.current) return;
        initializingRef.current = true;
        prevSplashServerUrlRef.current = splashServerUrl;
        prevLastFileRef.current = lastFile;
        try {
          // Get server configuration - check sessionStorage first (auto-detected), then state, then localStorage
          const userSettings = loadUserSettings();
          const autoDetected = sessionStorage.getItem('autoDetectedServerUrl');
          let serverUrl = autoDetected?.trim() || splashServerUrl?.trim() || userSettings.server?.trim() || '';

        // Load project settings from localStorage
        const projectName = getProjectName();
        if (projectName) {
          setProjectName(projectName);
        }

        const zoomLevel = getZoomLevel();
        if (zoomLevel) {
          const zoomPercent = `${zoomLevel}%` as
            | "50%"
            | "70%"
            | "100%"
            | "140%"
            | "200%";
          setZoomLevel(zoomPercent);
        }

        // Load debug level from settings
          const appSettings = getSettings();
          setDebugLevel(appSettings.debugLevel ?? 5);

        // PRIORITY 1: If server is configured, ALWAYS fetch from server first
        if (serverUrl) {
          (window as any).__ladder_setStatus?.(`Connecting to ${serverUrl}...`);
          try {
            let isMiniGame = isMiniGameTitle(projectName);
            let apiUrl = `${serverUrl}/api/ladder`;
            
            if (isMiniGame) {
              const fileName = titleToFileName(projectName);
              // Use direct fetch since dataService may not be configured to SERVER mode yet
              let existingFiles: string[] = [];
              try {
                const checkResp = await gatedFetch(`${serverUrl}/api/ladder/mini-games/check`);
                if (checkResp.ok) {
                  const checkData = await checkResp.json();
                  existingFiles = checkData.data?.files || [];
                }
              } catch (e) {
                console.warn('[INIT] Failed to check mini-game files:', e);
              }
  
              if (!existingFiles.includes(fileName)) {
                isMiniGame = false;
                console.debug('[INIT] Mini-game file not found, falling back to ladder');
              } else {
                apiUrl = `${serverUrl}/api/ladder/mini-games/read?fileName=${fileName}`;
              }
            }
            
            const response = await gatedFetch(apiUrl, {
              headers: apiKeyHeaders(splashApiKey),
            });
            
            if (response.ok) {
              // Save this as the last working config
              saveLastWorkingConfig(serverUrl, splashApiKey);
              
              const data = await response.json();
              const serverPlayers = data.data?.players || [];
              
              // Server responded OK — accept the data even if empty (e.g., after Clear All)
              (window as any).__ladder_setStatus?.(`Loaded ${serverPlayers.length} players from server`);
              const playersWithResults = serverPlayers.map((player: PlayerData) => ({
                ...player,
                gameResults: player.gameResults || [...DEFAULT_GAME_RESULTS],
              }));
              
              // Mark cells as saved if they have underscores
              playersWithResults.forEach((player: PlayerData) => {
                player.gameResults?.forEach((result: string | null, round: number) => {
                  if (result && result.endsWith('_')) {
                    markCellAsSaved(player.rank, round);
                  }
                });
              });
              
              setPlayers(playersWithResults);
              lastRefreshHash.current = computePlayersHash(playersWithResults);
              setSortBy(null);

              // Set mini-game file if we're in tournament mode
              if (isMiniGame) {
                dataService.setMiniGameFile(titleToFileName(projectName));
              }

              // Initialize hash with fetched players to avoid redundant server request
              if (typeof dataService.setHash === 'function') {
                dataService.setHash(serverPlayers);
              }

              if (serverPlayers.length === 0 && hasLocalPlayerData) {
                console.warn('[INIT]', 'Server returned empty but localStorage has data — clearing stale localStorage');
                dataService.savePlayers([]);
              } else {
                console.debug('[LadderForm]', `Loaded ${playersWithResults.length} players from server`);
              }
              (window as any).__ladder_setStatus?.(null);
              return;
            }
            
            // Server returned non-OK status — fall back to localStorage
            console.warn('[INIT]', `Server returned ${response.status}, falling back to localStorage`);
            if (!hasLocalPlayerData) {
              setRetryErrorMessage(`Server ${serverUrl} returned no data. Check the URL or load a file.`);
            }
          } catch (err) {
            console.warn('[INIT]', 'Failed to fetch from server, falling back to localStorage:', err);
          }
        }

        // PRIORITY 2: Fall back to localStorage if no server or server failed
        let localPlayers: PlayerData[] = [];
        
        if (isMiniGameTitle(projectName)) {
          // In mini-game mode, read from mini-game store
          try {
            const miniGameData = await dataService.readMiniGameFile(titleToFileName(projectName));
            if (miniGameData && miniGameData.players && miniGameData.players.length > 0) {
              localPlayers = miniGameData.players;
              dataService.setMiniGameFile(titleToFileName(projectName));
            }
          } catch (err) {
            console.warn('[INIT]', 'Failed to read mini-game file from localStorage:', err);
          }
        }
        
        if (localPlayers.length === 0) {
          localPlayers = getLocalPlayers();
        }

        if (localPlayers.length > 0) {
          try {
            const playersWithResults = localPlayers.map((player) => ({
              ...player,
              gameResults: player.gameResults || [...DEFAULT_GAME_RESULTS],
            }));
            setPlayers(playersWithResults);
            lastRefreshHash.current = computePlayersHash(playersWithResults);
            setSortBy(null);
            if (shouldLog(3)) {
              console.debug(
                `[LadderForm] Loaded ${playersWithResults.length} players from localStorage`,
              );
            }
            return;
          } catch (parseErr) {
            console.error('[INIT]', 'Failed to parse localStorage:', parseErr);
          }
        }

        // Load settings
        const settings = getSettings();
        if (settings) {
          console.debug(`[LadderForm] Loaded settings from storage:`, settings);
        }
      } catch (err) {
        console.error("[INIT] Failed to load from storage:", err);
      }

      // No data anywhere - start with empty ladder
      (window as any).__ladder_setStatus?.('Starting with empty ladder...');
      setPlayers([]);
      setSortBy(null);
      (window as any).__ladder_setStatus?.(null);
    };

    initializeData();
   }, [splashServerUrl, lastFile]);

 const loadPlayers = (file?: File) => {
    const fileToLoad = file || lastFile;

    if (!fileToLoad) {
      return;
    }

    startCapture();
    capture(`Loading file: ${fileToLoad.name} (${fileToLoad.size} bytes)`);

    if (shouldLog(10)) {
      console.debug(`[LadderForm] Loading file: ${fileToLoad.name}`);
    }
    const projectName = fileToLoad.name.replace(/\.[^.]+$/, "");
    console.debug(
      `>>> [LOAD FILE] Setting title from filename: "${projectName}"`,
    );
    setProjectName(projectName);
    setProjectNameStorage(projectName);
    setLastFile(fileToLoad);
    setSortBy(null);

    const reader = new FileReader();
    reader.onerror = (err) => {
      captureError('FileReader', err);
      showErrorWithLog(`Failed to read file: ${fileToLoad.name}`);
    };
    reader.onload = async (e) => {
      try {
        const text = e.target?.result as string;
        capture(`File read: ${text.length} chars, ${text.split('\n').length} lines`);

      // Guard: reject trophy report files loaded as ladder data
      if (isTrophyReport(text)) {
        capture('ERROR: File is a trophy report, not a ladder file');
        stopCapture();
        showErrorWithLog('This is a trophy report file, not a ladder file. Trophy reports cannot be loaded as player data.');
        return;
      }
      if (!isValidLadderHeader(text)) {
        capture('WARNING: File does not start with "Group" in header row');
        const ok = await showConfirmDialog('This file does not start with "Group" in the header row. It may not be a valid ladder file. Load it anyway?');
        if (!ok) {
          stopCapture();
          return;
        }
      }

      const lines = text.split("\n");
      let loadedPlayers: PlayerData[] = [];
      const allGameResults: (string | null)[][] = [];
      const numRounds = 31;

      // Detect file format issues (old-format: Version column in header, missing Group in data)
      const nonEmptyLines = lines.filter(l => l.trim());
      const formatInfo = detectTabFormat(nonEmptyLines);
      capture(`Format: headerFields=${formatInfo.headerFields}, dataFields=${formatInfo.dataFields}, missingGroup=${formatInfo.missingGroupColumn}, hasVersion=${formatInfo.hasVersionColumn}`);
      if (formatInfo.issues.length > 0) capture(`Format issues: ${formatInfo.issues.join('; ')}`);
      const formatWarnings: string[] = [];

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trimEnd();

        if (!line) continue;

        if (line.startsWith("Group")) {
          // Validate header Round 1 column
          const headerCols = line.split("\t");
          if (headerCols[13] && headerCols[13].trim() !== "1") {
            formatWarnings.push(`Header Round 1 column contains "${headerCols[13]}" instead of "1" — file may be corrupted.`);
          }
          continue;
        }

        let cols = line.split("\t");

        // Normalize: if data is missing Group column, prepend empty fields to align
        if (formatInfo.missingGroupColumn && cols.length < formatInfo.headerFields) {
          const padding = formatInfo.headerFields - cols.length;
          for (let k = 0; k < padding; k++) cols.unshift("");
        }
        // Legacy heuristic: if first field is long, assume Group is missing
        else if (cols[0].length > 2) {
          cols.unshift(" ");
        }

        const player = parsePlayerLine(cols.join("\t"));
        if (player && parseInt(String(player.rank)) > 0 && (player.lastName || player.firstName || player.nRating !== 0)) {
          loadedPlayers.push(player);
        }
      }

      // Report format issues
      if (formatInfo.issues.length > 0) {
        formatWarnings.push(...formatInfo.issues.map(i => `Format: ${i}`));
      }
      if (formatInfo.hasVersionColumn) {
        formatWarnings.push("Old-format file detected (Version column in header). Data normalized automatically.");
      }

      // Max 200 players limit
      if (loadedPlayers.length > 200) {
        loadedPlayers = loadedPlayers.slice(0, 200);
      }

      // Warn if active tournament and player count changes
      if (loadedPlayers.length > 0 && (miniGamesHaveResultsFlag || players.some(p => (p.gameResults || []).some(r => r && r.trim() !== '')))) {
        const oldCount = players.length;
        const newCount = loadedPlayers.length;
        if (oldCount !== newCount) {
          const ok = await showConfirmDialog(
            `Active tournament detected. Loading this file will change player count from ${oldCount} to ${newCount} and could corrupt current results. Continue?`
          );
          if (!ok) return;
        }
      }

      if (loadedPlayers.length > 0) {
        const numRounds = 31;
        // Wipe now only for the non-admin path (it saves immediately after).
        // Admin: the import is still unconfirmed — the wipe is deferred into
        // handleConfirmImport so Decline (or a page refresh while the dialog
        // is open) can't destroy the existing ladder.
        if (!isAdmin) removeAllKeysWithPrefix(getKeyPrefix());

        if (sortBy === "rank") {
          loadedPlayers.sort((a, b) => a.rank - b.rank);
        } else if (sortBy === "nRating") {
          loadedPlayers.sort((a, b) => compareByPseudoRating(a, b, p => (p.nRating && p.nRating !== 0) ? p.nRating : p.rating));
        } else if (sortBy === "rating") {
          loadedPlayers.sort((a, b) => compareByPseudoRating(a, b, p => p.rating || 0));
        } else if (sortBy === "byLastName") {
          loadedPlayers.sort((a, b) => Chess_Compare(a, b, "last", 0));
        } else if (sortBy === "byFirstName") {
          loadedPlayers.sort((a, b) => Chess_Compare(a, b, "first", 0));
        }

        const sortedGameResults: (string | null)[][] = [];

        loadedPlayers.forEach((player) => {
          const gameResults: (string | null)[] = [];
          for (let g = 0; g < numRounds; g++) {
            gameResults.push(allGameResults[player.rank - 1]?.[g] ?? null);
          }
          const playerIndex = loadedPlayers.indexOf(player);
          sortedGameResults[playerIndex] = gameResults;
        });

     const totalRoundsFilled = loadedPlayers.reduce((sum, p) => 
        sum + (p.gameResults || []).filter(r => r && r.trim() !== '').length, 0
      );
      const totalGamesPlayed = Math.floor(totalRoundsFilled / 2);

      if (!isAdmin) {
        await savePlayers(loadedPlayers);
      }


        if (isAdmin) {
          log('[LOAD_FILE]', 'Admin mode - showing import confirmation');
          const { blockingErrors, warnings, fixedPlayers } = checkPlayerRanks(loadedPlayers);
          if (fixedPlayers) {
            log('[LOAD_FILE]', '⚠ Duplicate ranks auto-fixed on import');
            capture('Duplicate ranks auto-fixed');
            setRankLoadErrors(warnings);
            loadedPlayers.length = 0;
            loadedPlayers.push(...fixedPlayers);
          } else {
            const allErrors = [...blockingErrors, ...warnings];
            if (allErrors.length > 0) {
              log('[LOAD_FILE]', '⚠ Rank issues found:', allErrors);
              capture(`Rank issues: ${allErrors.join('; ')}`);
              setRankLoadErrors(allErrors);
            } else {
              setRankLoadErrors([]);
            }
          }
           setPendingImport({
             players: loadedPlayers,
             filename: projectName,
             playerCount: loadedPlayers.length,
             totalRoundsFilled,
             totalGamesPlayed,
             file: fileToLoad,
           });
        } else {
          setPlayers(loadedPlayers);
          setSortBy(null);
          capture(`Loaded ${loadedPlayers.length} players successfully`);
        }
      } else {
        capture('WARNING: No valid players found in file');
      }

      stopCapture();
    } catch (error) {
      captureError('loadPlayers', error);
      showErrorWithLog(`Failed to load file: ${fileToLoad.name}`);
      stopCapture();
    }
    };

    reader.readAsText(fileToLoad);
  };

  const loadZipFile = async (file: File) => {
    startCapture();
    capture(`Loading zip file: ${file.name} (${file.size} bytes)`);
    try {
      const arrayBuffer = await file.arrayBuffer();
      capture('Reading zip array buffer');
      const JSZip = (await import('jszip')).default;
      const zip = await JSZip.loadAsync(arrayBuffer);
      capture(`Zip contains ${Object.keys(zip.files).length} entries`);

      const imported: string[] = [];
      const errors: string[] = [];
      let ladderContent: string | null = null;
      const miniGameContents: Array<{ name: string; content: string }> = [];

      // First pass: extract ladder.tab and collect mini-game contents
      const sortedFiles = Object.keys(zip.files).sort();
      for (const fileName of sortedFiles) {
        if (fileName.endsWith('/')) continue;
        const fileContent = await zip.file(fileName)?.async('string');
        if (!fileContent) continue;

        if (fileName === 'ladder.tab') {
          ladderContent = fileContent;
          imported.push(fileName);
          capture(`Found ladder.tab (${fileContent.length} chars)`);
        } else if (MINI_GAME_FILES.includes(fileName)) {
          miniGameContents.push({ name: fileName, content: fileContent });
          imported.push(fileName);
        }
        // Trophy files and unknown files are silently skipped
      }

      // Load club ladder FIRST so mini-game validation has the correct player list
      if (ladderContent) {
        if (isTrophyReport(ladderContent)) {
          showErrorWithLog('ladder.tab appears to be a trophy report, not a ladder file.');
          return;
        }

        const lines = ladderContent.split('\n');
        const loadedPlayers: PlayerData[] = [];

        // Detect file format issues
        const nonEmptyLines = lines.filter(l => l.trim());
        const zipFormatInfo = detectTabFormat(nonEmptyLines);

        for (const line of lines) {
          const trimmed = line.trimEnd();
          if (!trimmed || trimmed.startsWith('Group')) continue;

          let cols = trimmed.split('\t');

          // Normalize: if data is missing Group column, prepend empty fields to align
          if (zipFormatInfo.missingGroupColumn && cols.length < zipFormatInfo.headerFields) {
            const padding = zipFormatInfo.headerFields - cols.length;
            for (let k = 0; k < padding; k++) cols.unshift('');
          }
          // Legacy heuristic: if first field is long, assume Group is missing
          else if (cols[0].length > 2) cols.unshift(' ');

          const player = parsePlayerLine(cols.join('\t'));
          if (player && parseInt(String(player.rank)) > 0 && (player.lastName || player.firstName || player.nRating !== 0)) {
            loadedPlayers.push(player);
          }
        }

        if (loadedPlayers.length > 200) {
          loadedPlayers.splice(200);
        }

        if (loadedPlayers.length > 0) {
          // Warn if active tournament and player count changes
          if (miniGamesHaveResultsFlag || players.some(p => (p.gameResults || []).some(r => r && r.trim() !== ''))) {
            const oldCount = players.length;
            const newCount = loadedPlayers.length;
            if (oldCount !== newCount) {
              const ok = await showConfirmDialog(
                `Active tournament detected. Loading this file will change player count from ${oldCount} to ${newCount} and could corrupt current results. Continue?`
              );
              if (!ok) return;
            }
          }

          loadedPlayers.sort((a, b) => a.rank - b.rank);
          // Wipe now only for the non-admin path (saves immediately after).
          // Admin: deferred into handleConfirmImport — see the loadPlayers path.
          if (!isAdmin) removeAllKeysWithPrefix(getKeyPrefix());

          if (!isAdmin) {
            await savePlayers(loadedPlayers);
          }

          if (isAdmin) {
            const { blockingErrors, warnings, fixedPlayers } = checkPlayerRanks(loadedPlayers);
            if (fixedPlayers) {
              setRankLoadErrors(warnings);
              loadedPlayers.length = 0;
              loadedPlayers.push(...fixedPlayers);
            } else {
              setRankLoadErrors([...blockingErrors, ...warnings]);
            }
            setPendingImport({
              players: loadedPlayers,
              filename: file.name.replace('.zip', ''),
              playerCount: loadedPlayers.length,
              totalRoundsFilled: loadedPlayers.reduce(
                (sum, p) => sum + (p.gameResults || []).filter(r => r && r.trim() !== '').length, 0
              ),
              totalGamesPlayed: Math.floor(
                loadedPlayers.reduce(
                  (sum, p) => sum + (p.gameResults || []).filter(r => r && r.trim() !== '').length, 0
                ) / 2
              ),
              file,
            });
          } else {
            setPlayers(loadedPlayers);
            setSortBy(null);
          }

          const title = file.name.replace('.zip', '').replace(/\.[^.]+$/, '');
          setProjectName(title);
          setProjectNameStorage(title);
        }
      }

      // Import mini-games AFTER club ladder is loaded (validation needs player list)
      // Batch all mini-games into one import to avoid per-file cleanup deleting previous imports
      if (miniGameContents.length > 0) {
        const batchContent = miniGameContents.map(({ name, content }) => `=== ${name} ===\n${content}`).join('\n');
        capture(`Importing ${miniGameContents.length} mini-game(s): ${miniGameContents.map(({ name }) => name).join(', ')}`);
        const result = await dataService.importMiniGameFiles(batchContent);
        if (result.imported.length > 0) capture(`Imported: ${result.imported.join(', ')}`);
        if (result.errors.length > 0) result.errors.forEach((e: string) => capture(`Mini-game error: ${e}`));
        errors.push(...result.errors);
      }

      // Refresh available mini-games list in UI
      await fetchAvailableMiniGames();

      // Show summary
      const uniqueImported = [...new Set(imported)];
      let message = `Imported ${uniqueImported.length} file(s): ${uniqueImported.join(', ')}`;
      if (ladderContent) {
        const count = ladderContent.split('\n').filter(l => {
          const cols = l.trimEnd().split('\t');
          return cols[4] && parseInt(cols[4]) > 0 && (cols[1] || cols[2]);
        }).length;
        message += ` | Club ladder: ${count} players`;
      }
      if (errors.length > 0) {
        message += `\nErrors: ${errors.join(', ')}`;
        errors.forEach(e => capture(`Summary error: ${e}`));
      }
      capture(`Done: ${message}`);
      stopCapture();
      if (errors.length > 0) {
        showErrorWithLog(message);
      } else {
        showAlertDialog(message);
      }
    } catch (error) {
      captureError('loadZipFile', error);
      showErrorWithLog(`Failed to load zip file: ${file.name}`);
      stopCapture();
    }
  };

  const handleConfirmImport = async () => {
    debugClick("Import:Confirm");
    if (!pendingImport) return;

    log('[LOAD_FILE]', 'Admin mode - accepting import: ' + pendingImport.filename);
    setPlayers(pendingImport.players);
    setPendingImport(null);
    setRankLoadErrors([]);
    
    (window as any).__ladder_setStatus?.('Saving to server...');
    try {
      const serverUrl = getServerUrl();
      if (!serverUrl) throw new Error('No server URL configured');

      const formData = new FormData();
      formData.append('file', pendingImport.file);

      const userSettings = loadUserSettings();
      const headers: Record<string, string> = { ...apiKeyHeaders(userSettings.apiKey) };

      const response = await gatedFetch(`${serverUrl}/api/admin/upload`, {
        method: 'POST',
        headers,
        body: formData,
      });

      if (!response.ok) {
        const errorData = await response.json();
        const message = errorData.error?.message || 'Upload failed';
        if (message.includes('Trophy report') || message.includes('Group')) {
          alert(message);
        }
        throw new Error(message);
      }

      // Import accepted + uploaded: wipe the old set now (deferred from load —
      // see the loadPlayers/loadZipFile paths), then persist. Wiping only on
      // upload success means a failed upload leaves the local cache untouched.
      removeAllKeysWithPrefix(getKeyPrefix());
      await savePlayers(pendingImport.players, false, true);
      log('[LOAD_FILE]', '✓ Import uploaded to server');
      (window as any).__ladder_setStatus?.(null);
    } catch (err) {
      log('[LOAD_FILE]', '✗ Failed to save import:', err);
      (window as any).__ladder_setStatus?.('Failed to save to server');
      setTimeout(() => (window as any).__ladder_setStatus?.(null), 3000);
    }
  };

  const handleDeclineImport = async () => {
    debugClick("Import:Decline");
    log('[LOAD_FILE]', 'Admin mode - declined import: ' + pendingImport?.filename);
    setPendingImport(null);
    setRankLoadErrors([]);
    
    (window as any).__ladder_setStatus?.('Restoring from server...');
    try {
      const userSettings = loadUserSettings();
      const serverUrl = userSettings.server?.trim();
      
      if (serverUrl) {
        const response = await gatedFetch(`${serverUrl}/api/ladder`, {
          headers: {},
        });
        
        if (response.ok) {
          const data = await response.json();
          const serverPlayers = data.data?.players || [];
          
          if (serverPlayers && serverPlayers.length > 0) {
            setPlayers(serverPlayers.map((p: PlayerData) => ({
              ...p,
              gameResults: p.gameResults || [...DEFAULT_GAME_RESULTS],
            })));
            log('[LOAD_FILE]', '✓ Restored from server');
          } else {
            log('[LOAD_FILE]', '⚠ Server returned empty data after decline');
          }
        } else {
          log('[LOAD_FILE]', '⚠ Failed to restore from server (status ' + response.status + ')');
        }
      }
    } catch (err) {
      log('[LOAD_FILE]', '✗ Failed to restore from server:', err);
    }
    
    (window as any).__ladder_setStatus?.(null);
  };

  const handleRestoreBackup = async (filename: string) => {
    debugClick(`Restore Backup:${filename}`);
    console.debug('[RESTORE_BACKUP]', 'Selected backup:', filename);
    setShowRestoreBackupDialog(false);
    
    (window as any).__ladder_setStatus?.('Restoring from backup...');
    try {
      const userSettings = loadUserSettings();
      const serverUrl = userSettings.server?.trim();
      
      if (serverUrl) {
        // Restore the backup on server first
        const headers: Record<string, string> = { "Content-Type": "application/json", ...apiKeyHeaders(userSettings.apiKey) };
        const restoreResponse = await gatedFetch(`${serverUrl}/api/admin/backups/restore/${encodeURIComponent(filename)}`, {
          method: "POST",
          headers,
        });
        
        if (!restoreResponse.ok) {
          throw new Error(`HTTP ${restoreResponse.status}`);
        }
        
        // Fetch the restored data to show preview
        const response = await gatedFetch(`${serverUrl}/api/ladder`, {
          headers: {},
        });
        
        if (response.ok) {
          const data = await response.json();
          const serverPlayers = data.data?.players || [];
          
          if (serverPlayers && serverPlayers.length > 0) {
            const restoredPlayers = serverPlayers.map((p: PlayerData) => ({
              ...p,
              gameResults: p.gameResults || [...DEFAULT_GAME_RESULTS],
            }));
            log('[RESTORE_BACKUP]', '✓ Backup data loaded for preview');
            
            if (isAdmin) {
              setPendingRestore({
                players: restoredPlayers,
                backupFilename: filename,
              });
            } else {
              setPlayers(restoredPlayers);
              await savePlayers(restoredPlayers, true);
              log('[RESTORE_BACKUP]', '✓ Backup applied and saved (user mode)');
            }
          } else {
            log('[RESTORE_BACKUP]', '⚠ Server returned empty data after restore');
          }
        } else {
          log('[RESTORE_BACKUP]', '⚠ Failed to fetch ladder data (status ' + response.status + ')');
        }
      }
    } catch (err) {
      log('[RESTORE_BACKUP]', '✗ Failed to restore backup:', err);
      (window as any).__ladder_setStatus?.('Failed to restore from backup');
      setTimeout(() => (window as any).__ladder_setStatus?.(null), 3000);
    } finally {
      (window as any).__ladder_setStatus?.(null);
    }
  };

  const handleConfirmRestore = async () => {
    debugClick("Restore:Confirm");
    if (!pendingRestore) return;

    log('[RESTORE_BACKUP]', 'Admin mode - confirming restore: ' + pendingRestore.backupFilename);
    setPlayers(pendingRestore.players);
    setPendingRestore(null);
    
    (window as any).__ladder_setStatus?.('Saving backup to server...');
    try {
      await savePlayers(pendingRestore.players, true);
      log('[RESTORE_BACKUP]', '✓ Backup restore confirmed and saved');
      (window as any).__ladder_setStatus?.(null);
    } catch (err) {
      log('[RESTORE_BACKUP]', '✗ Failed to save backup restore:', err);
      (window as any).__ladder_setStatus?.('Failed to save to server');
      setTimeout(() => (window as any).__ladder_setStatus?.(null), 3000);
    }
  };

  const handleDeclineRestore = () => {
    debugClick("Restore:Decline");
    log('[RESTORE_BACKUP]', 'Admin mode - declined restore: ' + pendingRestore?.backupFilename);
    setPendingRestore(null);
    setShowRestoreBackupDialog(true);
    (window as any).__ladder_setStatus?.(null);
  };

  const checkPlayerRanks = (playersList: PlayerData[]): { blockingErrors: string[], warnings: string[], fixedPlayers?: PlayerData[] } => {
     const blockingErrors: string[] = [];
     const warnings: string[] = [];
     if (playersList.length === 0) return { blockingErrors, warnings };

     // Check for duplicates — surface as blocking error
     const dupRanks = detectDuplicateRanks(playersList);
     if (dupRanks.length > 0) {
       const dupMsg = `Duplicate ranks detected: ${dupRanks.join(', ')}. Fix duplicates before recalculating.`;
       blockingErrors.push(dupMsg);
       console.debug(`[RANK ERROR] ${dupMsg}`);
       // Still auto-fix for downstream processing
       const seen2 = new Map<number, PlayerData>();
       const fixedPlayers: PlayerData[] = [];
       for (const p of playersList) {
         if (seen2.has(p.rank)) {
           const used = new Set(fixedPlayers.map(fp => fp.rank));
           let newR = p.rank + 1;
           while (used.has(newR)) newR++;
           fixedPlayers.push({ ...p, rank: newR });
         } else {
           seen2.set(p.rank, p);
           fixedPlayers.push(p);
         }
       }
       return { blockingErrors, warnings, fixedPlayers };
     }

     // Check for gaps (warning)
     const missing = detectMissingRanks(playersList);
     if (missing.length > 0) {
       warnings.push(`Missing ranks: ${missing.join(', ')}`);
     }

     return { blockingErrors, warnings };
   };

  const fixPlayerRanks = (playersList: PlayerData[]): PlayerData[] => {
    const deduped = new Map<number, PlayerData>();
    for (const p of playersList) {
      if (!deduped.has(p.rank)) {
        deduped.set(p.rank, p);
      }
    }
    const sorted = [...deduped.values()].sort((a, b) => {
      const ratingA = a.rating || 0;
      const ratingB = b.rating || 0;
      if (ratingA !== ratingB) return ratingB - ratingA;
      return a.rank - b.rank;
    });
    return sorted.map((player, index) => ({
      ...player,
      rank: index + 1,
    }));
  };

  const checkGameErrors = (): {
    hasErrors: boolean;
    matches: MatchData[];
    errors: ValidationResult[];
    errorCount: number;
    playerResultsByMatch?: Map<string, any[]>;
    rankBlockingErrors?: string[];
    rankWarnings?: string[];
    fixedPlayers?: PlayerData[];
  } => {
    return checkGameErrorsWithPlayers(players);
  };

  const checkGameErrorsWithPlayers = (playersList: PlayerData[]): {
    hasErrors: boolean;
    matches: MatchData[];
    errors: ValidationResult[];
    errorCount: number;
    playerResultsByMatch?: Map<string, any[]>;
    rankBlockingErrors?: string[];
    rankWarnings?: string[];
    fixedPlayers?: PlayerData[];
  } => {
    if (playersList.length === 0) {
      console.error("No players to process");
      return { hasErrors: false, matches: [], errors: [], errorCount: 0 };
    }

    const { blockingErrors, warnings, fixedPlayers } = checkPlayerRanks(playersList);
    const effectivePlayers = fixedPlayers ?? playersList;

    const { matches, hasErrors, errorCount, errors, playerResultsByMatch } =
      processGameResults(effectivePlayers, 31);
    if (shouldLog(4)) {
      console.debug(`Validated ${matches.length} matches, errors: ${errorCount}`);
    }

    if (warnings.length > 0 || (hasErrors && errors.length > 0)) {
      if (warnings.length > 0) {
        console.warn("Rank warnings:", warnings);
      }
      if (hasErrors && errors.length > 0) {
        console.warn("Game errors detected. Opening dialog for correction.");
        setPendingPlayers(effectivePlayers);
        setPendingMatches(matches);
        setPendingPlayerResultsByMatch(playerResultsByMatch);
        setCurrentError(errors[0]);
        setEntryCell({
          playerRank: errors[0].playerRank,
          round: errors[0].resultIndex,
        });
        setWalkthroughErrors(errors);
        setWalkthroughIndex(0);
      }
    }

    setIsRecalculating(true);

    return { hasErrors, matches, errors, errorCount, playerResultsByMatch, rankBlockingErrors: blockingErrors.length > 0 ? blockingErrors : undefined, rankWarnings: warnings.length > 0 ? warnings : undefined, fixedPlayers };
  };

  // Check errors across all ladders (main + mini-games), switch to first ladder with errors
  const checkAllLaddersErrors = async () => {
    const { matches, hasErrors, errorCount, errors, playerResultsByMatch } =
      processGameResults(players, 31);

    // Check main ladder first
    if (hasErrors && errors.length > 0) {
      // Already on main ladder, show errors
      setPendingPlayers(players);
      setPendingMatches(matches);
      setPendingPlayerResultsByMatch(playerResultsByMatch);
      setCurrentError(errors[0]);
      setEntryCell({
        playerRank: errors[0].playerRank,
        round: errors[0].resultIndex,
      });
      setWalkthroughErrors(errors);
      setWalkthroughIndex(0);
      setIsRecalculating(true);
      return;
    }

    // Check each mini-game
    const miniGameFiles = await dataService.getMiniGameFiles();
    for (const fileName of miniGameFiles) {
      const miniGameData = await dataService.readMiniGameFile(fileName);
      if (!miniGameData || !miniGameData.players || miniGameData.players.length === 0) continue;

      const { blockingErrors, warnings } = checkPlayerRanks(miniGameData.players);
      const effectivePlayers = blockingErrors.length === 0 ? miniGameData.players : (warnings.length > 0 ? miniGameData.players : miniGameData.players);

      const { matches: mm, hasErrors: mh, errorCount: mc, errors: me, playerResultsByMatch: mp } =
        processGameResults(effectivePlayers, 31);

      if (mh && me.length > 0) {
        // Switch to this mini-game and show errors
        log('[CHECK ALL]', `Errors found in ${fileName} (${mc} errors) — switching`);
        dataService.setMiniGameFile(fileName);
        const title = fileName.replace('.tab', '');
        setProjectName(title);
        setProjectNameStorage(title);

        const targetPlayers = await dataService.fetchMiniGamePlayers();
        setPlayers(targetPlayers);
        setPendingPlayers(targetPlayers);
        setPendingMatches(mm);
        setPendingPlayerResultsByMatch(mp);
        setCurrentError(me[0]);
        setEntryCell({
          playerRank: me[0].playerRank,
          round: me[0].resultIndex,
        });
        setWalkthroughErrors(me);
        setWalkthroughIndex(0);
        setIsRecalculating(true);
        return;
      }
    }

    // No errors found in any ladder
    alert('No errors found across all ladders.');
  };

  // Enter Games mode handlers
  const handleEnterGamesMenu = () => {
    debugClick("Enter Games");
    console.debug(">>> [MENU ACTION] Enter Games");
    
    // Exit admin mode if currently in it
    if (isAdmin) {
      console.debug(">>> [ENTER_GAMES] Exiting admin mode");
      setIsAdmin(false);
    }
    
    setIsEnterGamesMode(true);
    // Find first empty cell
    for (let rank = 1; rank <= players.length; rank++) {
      const player = players.find(p => p.rank === rank);
      if (!player) continue;
      for (let round = 0; round < 31; round++) {
        const cellValue = player.gameResults?.[round];
        if (!cellValue || cellValue.trim() === "") {
          setEntryCell({ playerRank: rank, round });
          return;
        }
      }
    }
    // No empty cells found
    alert("No empty cells available for game entry.");
    setIsEnterGamesMode(false);
  };

  /**
   * Find the next empty cell after a given position
   * @returns { playerRank, round } or null if no more empty cells
   */
  const findNextEmptyCell = (startRank: number, startRound: number): { playerRank: number; round: number } | null => {
    // Search from the cell after the current one
    for (let rank = startRank; rank <= players.length; rank++) {
      const player = players.find(p => p.rank === rank);
      if (!player) continue;
      
      // If this is the starting rank, start from next round; otherwise start from round 0
      const startR = rank === startRank ? startRound + 1 : 0;
      
      for (let round = startR; round < 31; round++) {
        const cellValue = player.gameResults?.[round];
        if (!cellValue || cellValue.trim() === "") {
          return { playerRank: rank, round };
        }
      }
    }
    
    // If no more cells found from current position, search from beginning
    for (let rank = 1; rank < startRank; rank++) {
      const player = players.find(p => p.rank === rank);
      if (!player) continue;
      
      for (let round = 0; round < 31; round++) {
        const cellValue = player.gameResults?.[round];
        if (!cellValue || cellValue.trim() === "") {
          return { playerRank: rank, round };
        }
      }
    }
    
    return null; // No empty cells found
  };

const handleRandomResult = (setter: (value: string) => void) => {
    if (visiblePlayers.length < 2) return;
    const i = Math.floor(Math.random() * visiblePlayers.length);
    let j = Math.floor(Math.random() * (visiblePlayers.length - 1));
    j = j >= i ? j + 1 : j;
    const p1 = visiblePlayers[i];
    const p2 = visiblePlayers[j];
    const diff = (p1.nRating ?? p1.rating) - (p2.nRating ?? p2.rating);
    const expected = 1 / (1 + Math.pow(10, -diff / 400));
    const pickResult = () => {
      const takeDraw = Math.min(0.05, expected) + Math.min(0.05, 1 - expected);
      const winP = expected - Math.min(0.05, expected);
      const r = Math.random();
      return r < winP ? 'W' : r < winP + takeDraw ? 'D' : 'L';
    };
    const isDual = Math.random() < 0.3;
    setter(isDual
      ? `${p1.rank}${pickResult()}${pickResult()}${p2.rank}`
      : `${p1.rank}${pickResult()}${p2.rank}`);
  };

     const handleEnterRecalculateSave = async (correctedString: string) => {
      if (!entryCell) {
        if (shouldLog(5)) console.log("[ENTER_GAMES] ABORT: entryCell is null, cannot save result \"" + correctedString + "\"");
        return;
      }

      const activeFile = dataService.getMiniGameFile() || 'ladder.tab';
      if (shouldLog(5)) console.log("[ENTER_GAMES] Active file: " + activeFile + " | Entered \"" + correctedString + "\" for cell P" + entryCell.playerRank + " R" + (entryCell.round + 1));
      log('[ENTER_GAMES]', 'Active file: ' + activeFile + ' | Entered "' + correctedString + '" for cell P' + entryCell.playerRank + ' R' + (entryCell.round + 1));
      console.debug('[ENTER_GAMES_DEBUG] START: entryCell=P' + entryCell.playerRank + ' R' + (entryCell.round + 1) + ', input="' + correctedString + '"');

    // Mark local changes if we're in server down mode
    if (isServerDownMode()) {
      markLocalChanges();
    }

    // Parse the game result to extract opponent ranks (SOURCE parse)
    const parsedResult = updatePlayerGameData(
      correctedString.replace(/_$/, ""),
      true,
    );

    if (!parsedResult.isValid) {
      if (shouldLog(5)) console.log("[ENTER_GAMES] PARSE FAILED for \"" + correctedString + "\" — error=" + (parsedResult.error ?? 'unknown') + ", players=[" + (parsedResult.parsedPlayer1Rank ?? 0) + "," + (parsedResult.parsedPlayer2Rank ?? 0) + "," + (parsedResult.parsedPlayer3Rank ?? 0) + "," + (parsedResult.parsedPlayer4Rank ?? 0) + "] — cells NOT filled, proceeding to recalculateAndSave with existing data");
      if (shouldLog(5)) console.debug('[ENTER_GAMES] SKIPPED fillCell: parse failed for "' + correctedString + '" — error=' + (parsedResult.error ?? 'unknown'));
    } else {
      const p1Rank = parsedResult.parsedPlayer1Rank || 0;
      const p2Rank = parsedResult.parsedPlayer2Rank || 0;
      const p3Rank = parsedResult.parsedPlayer3Rank || 0;
      const p4Rank = parsedResult.parsedPlayer4Rank || 0;

       const is4Player = p3Rank > 0 && p4Rank > 0;

       // Use normalized string - same for all players in the game
       const normalizedResult = (parsedResult.normalizedString || parsedResult.resultString || correctedString).replace(/_$/, "").toUpperCase();
       const resultToStore = normalizedResult + "_";

       log('[ENTER_GAMES]', (is4Player ? '4P' : '2P') + ' OUTPUT: "' + resultToStore + '"');

       // Find first empty round for each player (they don't need to be in the same
       // round). Reads playersRef.current, NOT the `players` closure: two rapid
       // submissions would otherwise both see the same "first empty" round and
       // collide (the ref is updated synchronously by every mutation path).
       const findFirstEmpty = (playerRank: number): number => {
         const p = playersRef.current.find(pl => pl.rank === playerRank);
         if (!p || !p.gameResults) return 30;
         for (let r = 0; r < 31; r++) {
           const v = p.gameResults[r]?.replace(/_+$/, "") || "";
           if (!v.trim()) return r;
         }
         return 30;
       };
       const r1 = findFirstEmpty(p1Rank);
       const r2 = findFirstEmpty(p2Rank);
       const r3 = findFirstEmpty(p3Rank);
       const r4 = findFirstEmpty(p4Rank);
        if (shouldLog(5)) console.log("[ENTER_GAMES] First empty rounds: P" + p1Rank + "=R" + (r1+1) + ", P" + p2Rank + "=R" + (r2+1) + (is4Player ? ", P" + p3Rank + "=R" + (r3+1) + ", P" + p4Rank + "=R" + (r4+1) : ""));

      // Override mode: clear old matching results before filling new ones
      if (isEnterGamesOverride) {
        const playerToClear = players.find((p) => p.rank === entryCell.playerRank);
        const oldCellValue = playerToClear?.gameResults?.[entryCell.round]?.replace(/_+$/, "") || "";

        if (oldCellValue) {
          log('[ENTER_GAMES]', 'Override mode: clearing old result "' + oldCellValue + '"');
          const cellsToClear: { playerRank: number; round: number }[] = [];
          for (const player of players) {
            if (!player.gameResults) continue;
            for (let r = 0; r < player.gameResults.length; r++) {
              if (player.gameResults[r]?.replace(/_+$/, "") === oldCellValue) {
                cellsToClear.push({ playerRank: player.rank, round: r });
              }
            }
          }
          if (cellsToClear.length === 0) {
            cellsToClear.push({ playerRank: entryCell.playerRank, round: entryCell.round });
          }
          const updatedPlayers = players.map((p) => {
            const newGameResults = [...(p.gameResults || [])];
            let modified = false;
            for (const cell of cellsToClear) {
              if (cell.playerRank === p.rank && newGameResults[cell.round]?.replace(/_+$/, "") === oldCellValue) {
                newGameResults[cell.round] = "";
                modified = true;
              }
            }
            return modified ? { ...p, gameResults: newGameResults } : p;
          });
          setPlayers(updatedPlayers);
          log('[ENTER_GAMES]', 'Cleared ' + cellsToClear.length + ' old matching cells');
        }
      }

      // Validate player references exist BEFORE filling cells
      const allPlayerRanks = [parsedResult.parsedPlayer1Rank, parsedResult.parsedPlayer2Rank, parsedResult.parsedPlayer3Rank, parsedResult.parsedPlayer4Rank]
        .filter((r) => r && r > 0);
      const missingRanks = allPlayerRanks.filter((r) => !players.some((p) => p.rank === r));
      if (missingRanks.length > 0) {
        log('[ENTER_GAMES]', `Invalid player reference(s): ${missingRanks.join(', ')}`);
        // Extract existing valid matches so repopulateGameResults preserves them
        const { matches, playerResultsByMatch } = processGameResults(players, 31);
        setPendingPlayers(players);
        setPendingMatches(matches);
        setPendingPlayerResultsByMatch(playerResultsByMatch);
        setCurrentError({
          hashValue: 0,
          player1: parsedResult.parsedPlayer1Rank || 0,
          player2: parsedResult.parsedPlayer2Rank || 0,
          player3: parsedResult.parsedPlayer3Rank || 0,
          player4: parsedResult.parsedPlayer4Rank || 0,
          score1: 0,
          score2: 0,
          resultIndex: entryCell.round,
          isValid: false,
          error: 11,
          originalString: correctedString,
          playerRank: entryCell.playerRank,
        });
        setEntryCell({
          playerRank: entryCell.playerRank,
          round: entryCell.round,
        });
        setWalkthroughErrors([{
          hashValue: 0,
          player1: parsedResult.parsedPlayer1Rank || 0,
          player2: parsedResult.parsedPlayer2Rank || 0,
          player3: parsedResult.parsedPlayer3Rank || 0,
          player4: parsedResult.parsedPlayer4Rank || 0,
          score1: 0,
          score2: 0,
          resultIndex: entryCell.round,
          isValid: false,
          error: 11,
          originalString: correctedString,
          playerRank: entryCell.playerRank,
        }]);
        setWalkthroughIndex(0);
        setIsRecalculating(true);
        return;
      }

       // Helper: fill a player's cell at a specific round (in override mode, always overwrite).
       // Returns the NEW players array (immutable — prevents SSE refresh from losing
       // mutations) plus whether a cell was actually written: deltas must only be
       // queued for real writes, or the server buffer receives writes that never
       // happened locally (phantom deltas on skipped/missing cells).
       const fillCell = (playersArr: PlayerData[], playerRank: number, roundIdx: number, resultStr: string): { players: PlayerData[]; wrote: boolean } => {
        let wrote = false;
        const mapped = playersArr.map(p => {
          if (p.rank !== playerRank || roundIdx < 0 || roundIdx >= 31) return p;
          const currentResults = [...(p.gameResults || [])];
           if (isEnterGamesOverride) {
            currentResults[roundIdx] = resultStr;
            wrote = true;
            if (shouldLog(5)) console.log("[ENTER_GAMES] Overwrote cell P" + playerRank + " R" + (roundIdx + 1) + ': "' + resultStr + '"');
            log('[ENTER_GAMES]', 'Overwrote cell P' + playerRank + ' R' + (roundIdx + 1) + ': "' + resultStr + '"');
          } else {
            const existingValue = currentResults[roundIdx]?.replace(/_+$/, "") || "";
            if (!existingValue.trim()) {
              currentResults[roundIdx] = resultStr;
              wrote = true;
              if (shouldLog(5)) console.log("[ENTER_GAMES] Filled cell P" + playerRank + " R" + (roundIdx + 1) + ': "' + resultStr + '"');
              log('[ENTER_GAMES]', 'Filled cell P' + playerRank + ' R' + (roundIdx + 1) + ': "' + resultStr + '"');
            } else {
              if (shouldLog(5)) console.log("[ENTER_GAMES] SKIPPED cell P" + playerRank + " R" + (roundIdx + 1) + ': already has "' + existingValue + '" — new value "' + resultStr + '" NOT written');
              if (shouldLog(3)) {
                console.debug('[ENTER_GAMES_DEBUG] Cell SKIPPED (already filled): P' + playerRank + ' R' + (roundIdx + 1) + ' = "' + existingValue + '"');
              }
            }
          }
          return { ...p, gameResults: currentResults };
        });
        return { players: mapped, wrote };
      };

       // Base on playersRef.current — the freshest synchronous state (see
       // findFirstEmpty); the `players` closure can be one submission stale.
       let updatedPlayers = playersRef.current;
       const writtenDeltas: { playerRank: number; round: number }[] = [];

       if (is4Player) {
         let fill = fillCell(updatedPlayers, p1Rank, r1, resultToStore);
         updatedPlayers = fill.players;
         if (fill.wrote) writtenDeltas.push({ playerRank: p1Rank, round: r1 });
         fill = fillCell(updatedPlayers, p2Rank, r2, resultToStore);
         updatedPlayers = fill.players;
         if (fill.wrote) writtenDeltas.push({ playerRank: p2Rank, round: r2 });
         fill = fillCell(updatedPlayers, p3Rank, r3, resultToStore);
         updatedPlayers = fill.players;
         if (fill.wrote) writtenDeltas.push({ playerRank: p3Rank, round: r3 });
         fill = fillCell(updatedPlayers, p4Rank, r4, resultToStore);
         updatedPlayers = fill.players;
         if (fill.wrote) writtenDeltas.push({ playerRank: p4Rank, round: r4 });
       } else {
         let fill = fillCell(updatedPlayers, p1Rank, r1, resultToStore);
         updatedPlayers = fill.players;
         if (fill.wrote) writtenDeltas.push({ playerRank: p1Rank, round: r1 });
         fill = fillCell(updatedPlayers, p2Rank, r2, resultToStore);
         updatedPlayers = fill.players;
         if (fill.wrote) writtenDeltas.push({ playerRank: p2Rank, round: r2 });
       }
       // Only cells actually written get deltas (phantom-delta fix)
       for (const d of writtenDeltas) {
         addDelta({ type: 'GAME_RESULT', playerRank: d.playerRank, round: d.round, result: resultToStore });
       }

    // Commit filled cells to state BEFORE async recalculateAndSave to prevent
       // SSE refresh from overwriting with stale server data. Also update playersRef
       // synchronously so recalculateAndSave (which runs in the same event loop) sees
       // the mutations before the useEffect sync fires on the next render.
       playersRef.current = updatedPlayers;
       const roundMap: Record<number, number> = { [p1Rank]: r1, [p2Rank]: r2 };
       if (is4Player) { roundMap[p3Rank] = r3; roundMap[p4Rank] = r4; }
        const filledInfo = updatedPlayers.filter(p => roundMap.hasOwnProperty(p.rank)).map(p => 'P' + p.rank + '=R' + (roundMap[p.rank] + 1) + '="' + p.gameResults?.[roundMap[p.rank]] + '"').join(', ');
        if (shouldLog(5)) console.log("[ENTER_GAMES] Cells filled: " + filledInfo);
       console.debug('[ENTER_GAMES_DEBUG] After fillCell, updatedPlayers game results for affected players:', updatedPlayers.filter(p => roundMap.hasOwnProperty(p.rank)).map(p => ({ rank: p.rank, R: p.gameResults?.[roundMap[p.rank]] })));
       setPlayers(updatedPlayers);
    } // end else (isValid)

    // Store current cell position to find next empty cell after recalc
    const currentCell = { ...entryCell };

    // Call recalculateAndSave immediately with the updated players array
      if (shouldLog(5)) console.log("[ENTER_GAMES] Calling recalculateAndSave()...");
      log('[ENTER_GAMES]', 'Calling recalculateAndSave()...');

      // REUSE the existing recalculateAndSave function from Operations menu
      const hadErrors = await recalculateAndSave();
      const postRecalcResult = playersRef.current.find(p => p.rank === currentCell.playerRank)?.gameResults?.[currentCell.round];
      if (shouldLog(5)) console.log("[ENTER_GAMES] After recalculateAndSave: hadErrors=" + hadErrors + ", cell P" + currentCell.playerRank + " R" + (currentCell.round + 1) + " = \"" + postRecalcResult + "\"");
      console.debug('[ENTER_GAMES_DEBUG] After recalculateAndSave, playersRef game results at entry cell:', playersRef.current.filter(p => p.rank === currentCell.playerRank).map(p => ({ rank: p.rank, R: p.gameResults?.[currentCell.round] })));

      // After recalculateAndSave completes, check if errors were found
      if (hadErrors) {
        if (shouldLog(5)) console.log("[ENTER_GAMES] recalculateAndSave returned errors=true — showing error dialog for correction");
       log('[ENTER_GAMES]', 'Errors found during recalculation - showing error dialog');
       // isRecalculating stays true, ErrorDialog shows in recalculate mode with errors
       setEnterGamesError(null);
       console.debug(">>> [ENTER_RECALCULATE_SAVE] Errors found, waiting for correction");
       return;
     }
    
    // No errors found - reset isRecalculating so ErrorDialog switches back to enter-games mode
    setIsRecalculating(false);
    
    // After successful save, find next empty cell
    const nextCell = findNextEmptyCell(currentCell.playerRank, currentCell.round);
    
    if (nextCell) {
      if (shouldLog(5)) console.log("[ENTER_GAMES] Saved successfully — moving to next empty cell: P" + nextCell.playerRank + " R" + (nextCell.round + 1));
      log('[ENTER_GAMES]', 'Moving to next empty cell: P' + nextCell.playerRank + ' R' + (nextCell.round + 1));
      setEntryCell(nextCell);
      setTempGameResult(null);
    } else {
      if (shouldLog(5)) console.log("[ENTER_GAMES] Saved successfully — no more empty cells, exiting Enter Games mode");
      log('[ENTER_GAMES]', 'No more empty cells - exiting Enter Games mode');
      setIsEnterGamesMode(false);
      setEntryCell(null);
      setTempGameResult(null);
    }
    
    setEnterGamesError(null);
    setIsEnterGamesOverride(false);
    console.debug(">>> [ENTER_RECALCULATE_SAVE] Complete");
  };

  const handleEnterGamesClose = () => {
    debugClick("Enter Games:Close");
    console.debug(">>> [ENTER_GAMES_CLOSE] Exiting Enter Games mode");
    setIsEnterGamesMode(false);
    setEntryCell(null);
    setTempGameResult(null);
    setEnterGamesError(null);
    setIsEnterGamesOverride(false);
  };

  /**
   * Process pending New Day operation.
   * @param playersToTransform Players to apply New Day transformations to.
   * @param reRank Whether to re-rank players.
   * @param postSave Callback after save (e.g., clearSettings).
   * @param reload Whether to reload window after processing.
   */
  const processPendingNewDayOp = async (
    playersToTransform: PlayerData[],
    reRank: boolean,
    postSave?: () => void,
    reload = true
  ): Promise<boolean> => {
    const pendingNewDay = getPendingNewDay();
    if (!pendingNewDay) return false;

    console.debug(`>>> [NEW DAY] Processing with reRank=${reRank}`);

    const currentTitle = getProjectName();
    console.debug(`>>> [NEW DAY] Current title from storage: "${currentTitle}"`);
    console.debug(`>>> [NEW DAY] Next title will be: "${getNextTitle(currentTitle)}"`);

    const finalPlayers = processNewDayTransformations(playersToTransform, reRank);

    await savePlayers(finalPlayers);
    setProjectNameStorage(getNextTitle(currentTitle));
    clearPendingNewDay();
    postSave?.();

    if (shouldLog(10)) {
      console.debug(`New Day complete - Title: ${getNextTitle(currentTitle)}, ReRank: ${reRank}\n`);
    }

    setPlayers(finalPlayers);

    await endBatch();

    if (reload) {
      window.location.reload();
    }
    return true;
  };

  const recalculateRatings = async () => {
    console.debug(`>>> [BUTTON PRESSED] Recalculate Ratings - ${players.length} players, isAdmin=${isAdmin}`);

    // Mini-game mode guard: recalculation + the club-ladder sanity check
    // below operate on the CLUB dataset; in the mini-game view `players` is
    // the tournament snapshot, so recalculation would abort on bogus
    // divergence (or write recalculated "club" ratings into the mini file).
    if (dataService.getMiniGameFile()) {
      alert('Exit the mini-game view before recalculating ratings.');
      return;
    }

    try {
      (window as any).__ladder_setStatus?.(`Recalculating ratings...`);

      // Clear save status - all cells need to be re-saved after recalculation
      clearAllSaveStatus();

      // Start batch mode - defer server sync until all operations complete
      startBatch();

      // Sanity check: validate local data against club ladder
      const sanityIssues: string[] = [];

      // Check for duplicate ranks in local players
      {
        const dupRanks = detectDuplicateRanks(players);
        if (dupRanks.length > 0) {
          sanityIssues.push(`Duplicate ranks: ${dupRanks.join(', ')}`);
        }
      }

      // Compare against club ladder by rank
      const userSettings = loadUserSettings();
      const recalcServerUrl = userSettings.server?.trim();
      if (recalcServerUrl) {
        try {
          const clubResp = await gatedFetch(`${recalcServerUrl}/api/ladder`);
          if (clubResp.ok) {
            const clubData = await clubResp.json();
            const clubPlayers = clubData.data?.players || [];
            const check = validatePlayersAgainstClubLadder(players, clubPlayers);
            if (check.orphanRanks.length > 0) {
              sanityIssues.push(`Local players with no club ladder match at their rank: ranks ${check.orphanRanks.join(', ')}`);
            }
            if (check.countMismatch) {
              sanityIssues.push(`Player count mismatch: local=${check.localCount}, club=${check.clubCount}`);
            }
            if (check.diverged.length > 4) {
              alert(`Too many player mismatches with club ladder (${check.diverged.length} players differ).\n\nThis likely means you loaded a mini-game from a different ladder. Recalculate aborted.`);
              endBatch();
              return;
            }
            if (check.diverged.length > 0) {
              sanityIssues.push(`Data diverged for ${check.diverged.length} player(s): ${check.diverged.join(', ')}`);
            }
          }
        } catch (_e) {
          // Server unavailable, skip check
        }
      }

      // Report sanity issues
      if (sanityIssues.length > 0) {
        const msg = `Data integrity issues detected before recalculate:\n\n${sanityIssues.join('\n')}\n\nThis may be from importing a corrupted or mismatched mini-game file.`;
        if (sanityIssues.some(i => i.startsWith('Duplicate ranks'))) {
          alert(msg + '\n\nFix rank duplicates before recalculating.');
          endBatch();
          return;
        }
        if (!confirm(msg + '\n\nContinue anyway?')) {
          endBatch();
          return;
        }
      }

      // Track current working players to avoid mutating React state
      let currentPlayers = players;

      // Always build fresh matches from current UI state (no caching)
      console.debug('[RECALC] Checking game errors...');
      const result = checkGameErrors();
      console.debug(`[RECALC] Errors: ${result.hasErrors ? result.errors.length : 'none'}, Matches: ${result.matches.length}`);

      // Auto-fix duplicate ranks
      if (result.fixedPlayers) {
        console.debug(`[RECALC] Applying auto-fixed ranks for ${result.fixedPlayers.length} players`);
        setPlayers(result.fixedPlayers);
        currentPlayers = result.fixedPlayers;
      }

      // Fix rank warnings (missing/duplicate ranks) before New Day + ReRank
      if (result.rankWarnings && result.rankWarnings.length > 0) {
        const pendingNewDayJson = getPendingNewDay();
        if (pendingNewDayJson) {
          try {
            const pendingNewDay = JSON.parse(pendingNewDayJson);
            if (pendingNewDay.reRank === true) {
              console.debug('[RECALC] Fixing rank warnings before New Day + ReRank');
              const fixedPlayers = fixPlayerRanks(currentPlayers);
              console.debug(`[RECALC] Fixed ${currentPlayers.length} players to ${fixedPlayers.length} (removed duplicates)`);
              setPlayers(fixedPlayers);
              currentPlayers = fixedPlayers;
            }
} catch (_e) {
            // ignore
          }
        }
      }

      // Block on rank errors
      if (result.rankBlockingErrors && result.rankBlockingErrors.length > 0) {
        console.debug(`=== RECALC PAUSED === Rank blocking errors`);
        alert('Rank Errors:\n\n' + result.rankBlockingErrors.join('\n') + '\n\nPlease fix ranks before recalculating.');
        endBatch();
        return;
      }

      // If there are errors, show the error dialog and return early
      if (result.hasErrors && result.errors.length > 0) {
        console.debug(`=== RECALC PAUSED === Found ${result.errors.length} errors - showing error dialog`);
        return;
      }

      let matches: MatchData[] = result.matches;
      let playerResultsByMatch: Map<string, PlayerMatchResult[]> | undefined =
        result.playerResultsByMatch;

      console.debug(`\n=== RECALC START === Matches to process: ${matches.length}`);
      // Count existing game results before clear
      let totalExisting = 0;
      for (const p of currentPlayers) {
        const filled = p.gameResults.filter((r) => r !== null && r !== "");
        totalExisting += filled.length;
      }
      console.debug(`Total existing game results: ${totalExisting}`);

      console.debug('[RECALC] Repopulating game results...');
      const processedPlayers = repopulateGameResults(
        currentPlayers,
        matches,
        31,
        playerResultsByMatch,
      );

      let totalAfterRepop = 0;
      for (const p of processedPlayers) {
        const filled = p.gameResults.filter((r) => r !== null && r !== "");
        totalAfterRepop += filled.length;
      }
      console.debug(`Total results after repopulation: ${totalAfterRepop}`);

      console.debug('[RECALC] Calculating ratings...');
      const calculatedPlayers = calculateRatings(processedPlayers, matches).players;
      console.debug('[RECALC] Ratings calculated.');

      // Check for pending New Day operation (set by App.tsx before calling recalculate)
      const pendingNewDayData = getPendingNewDay();
      if (pendingNewDayData) {
        console.debug(
          `>>> [RECALC COMPLETE] Pending New Day detected: ${JSON.stringify(pendingNewDayData)}`,
        );
        try {
          const reRank = pendingNewDayData.reRank === true;
          if (await processPendingNewDayOp(calculatedPlayers, reRank, clearSettings)) {
            return;
          }
        } catch (err) {
          console.error("Failed to process pending New Day:", err);
          clearPendingNewDay();
        }
      }

      console.debug('[RECALC] Setting players and saving...');
      const normalizedPlayers = normalizePlayersAttendance(normalizePlayersTrophy(calculatedPlayers));
      setPlayers(normalizedPlayers);
      await savePlayers(normalizedPlayers);
      if (shouldLog(10)) {
        console.debug("Rating calculation complete\n");
      }

      // End batch mode - triggers single server sync with all accumulated changes
      console.debug('[RECALC] Ending batch mode...');
      await endBatch();
      
      console.debug('[RECALC] Recalculate complete.');
      (window as any).__ladder_setStatus?.(null);
    } catch (err) {
      console.error('[RECALC] ERROR:', err);
      console.error('[RECALC] Stack:', err instanceof Error ? err.stack : 'N/A');
      (window as any).__ladder_setStatus?.('Recalculate failed - see console');
      setTimeout(() => (window as any).__ladder_setStatus?.(null), 5000);
    } finally {
      // Batch-leak safety net: any path that skips its endBatch (the errors
      // dialog return above, a throw caught above) would otherwise leave the
      // batch buffer open — every later savePlayers would buffer into the
      // stale buffer and never commit. Paths that already ended their batch
      // leave isInBatch() false and are skipped.
      if (isInBatch()) await endBatch();
    }
  };

  useEffect(() => {
    if (onSetRecalculateRef) {
      onSetRecalculateRef(recalculateRatings);
    }
  }, [onSetRecalculateRef, recalculateRatings]);

 /**
    * Recalculate ratings AND save to server/localStorage in one operation
    * This is the primary save operation for users
    */
   const recalculateAndSave = async (): Promise<boolean> => {
      log('[RECALC]', 'Starting recalculate_and_save');

    // Check for pending New Day operation (set by App.tsx before calling recalculate)
    const pendingNewDayData = getPendingNewDay();
    if (pendingNewDayData) {
      console.debug(
        `>>> [RECALC COMPLETE] Pending New Day detected: ${JSON.stringify(pendingNewDayData)}`,
      );
      try {
        const reRank = pendingNewDayData.reRank === true;
        let playersToTransform = normalizePlayersAttendance(normalizePlayersTrophy(players));
        if (reRank) {
          playersToTransform = fixPlayerRanks(playersToTransform);
        }
        if (await processPendingNewDayOp(playersToTransform, reRank, clearSettings)) {
          return false;
        }
      } catch (err) {
        console.error("Failed to process pending New Day (recalculateAndSave):", err);
        clearPendingNewDay();
      }
    }

     // Admin mode: fetch fresh server data, merge with local, then push back atomically
       if (isAdmin) {
         log('[RECALC]', 'Admin mode - fetching server data and calculating');

         // Clear save status - all cells need to be re-saved after recalculation
         clearAllSaveStatus();

          // Fetch fresh data from server before calculating to avoid losing user-reported games
          const serverUrl = loadUserSettings().server?.trim();
          // Use playersRef.current (synced on setPlayers) instead of stale closure
          let mergePlayers: PlayerData[] = playersRef.current;

          if (serverUrl) {
            try {
              const response = await gatedFetch(`${serverUrl}/api/ladder`);
              if (response.ok) {
                 const data = await response.json();
                 const serverPlayers = data.data?.players || [];

                 // Debug: show local state before merge
                 if (debugLevel <= 5) {
                   console.log(`[RECALC MERGE] Local players=${playersRef.current.length}, server players=${serverPlayers.length}`);
                   for (const lp of playersRef.current) {
                     if (lp.gameResults) {
                       for (let r = 0; r < lp.gameResults.length; r++) {
                         const val = lp.gameResults[r];
                         if (val) console.log(`[RECALC MERGE] LOCAL P${lp.rank} R${r} = "${val}"`);
                       }
                     }
                   }
                 }

                // Sanity check: validate local data against club ladder
                const adminSanityIssues: string[] = [];
                {
                  const dupRanks = detectDuplicateRanks(playersRef.current);
                  if (dupRanks.length > 0) {
                    adminSanityIssues.push(`Duplicate ranks: ${dupRanks.join(', ')}`);
                  }
                }
                const adminCheck = validatePlayersAgainstClubLadder(playersRef.current, serverPlayers);
                if (adminCheck.orphanRanks.length > 0) adminSanityIssues.push(`Orphan ranks (no server match): ${adminCheck.orphanRanks.join(', ')}`);
                if (adminCheck.countMismatch) adminSanityIssues.push(`Player count mismatch: local=${adminCheck.localCount}, server=${adminCheck.clubCount}`);
                if (adminCheck.diverged.length > 4) {
                  if (shouldLog(5)) console.debug('[RECALC] ABORT: too many player mismatches (' + adminCheck.diverged.length + ' players differ) — likely wrong mini-game file');
                  alert(`Too many player mismatches with club ladder (${adminCheck.diverged.length} players differ).\n\nThis likely means you loaded a mini-game from a different ladder. Recalculate aborted.`);
                  return true;
                }
                if (adminCheck.diverged.length > 0) adminSanityIssues.push(`Data diverged for ${adminCheck.diverged.length} player(s): ${adminCheck.diverged.join(', ')}`);
                if (adminSanityIssues.length > 0) {
                  const msg = `Data integrity issues detected before recalculate:\n\n${adminSanityIssues.join('\n')}\n\nThis may be from importing a corrupted or mismatched mini-game file.`;
                  if (adminSanityIssues.some(i => i.startsWith('Duplicate ranks'))) {
                    if (shouldLog(5)) console.debug('[RECALC] ABORT: duplicate ranks detected — ' + adminSanityIssues.filter(i => i.startsWith('Duplicate ranks')).join('; '));
                    alert(msg + '\n\nFix rank duplicates before recalculating.');
                    return true;
                  }
                  if (!confirm(msg + '\n\nContinue anyway?')) {
                    if (shouldLog(5)) console.debug('[RECALC] ABORT: user declined to continue with data integrity issues');
                    return true;
                  }
                }

                // Merge: take player data from server, keep local nRatings, and merge
                // gameResults cell-by-cell so local unconfirmed entries are not lost
                const recalcPendingDeletes = getPendingDeletes();
                mergePlayers = serverPlayers.map((sp: PlayerData) => {
                   const localPlayer = playersRef.current.find(lp => lp.rank === sp.rank);
                   const mergedResults = (sp.gameResults || [...DEFAULT_GAME_RESULTS]).map(
                     (serverCell: string | null, idx: number) => {
                       // A queued cell delete outranks every carried value,
                       // otherwise recalc resurrects it from the server copy
                       if (recalcPendingDeletes.has(`${sp.rank}:${idx}`)) {
                         return null;
                       }
                       const localCell = localPlayer?.gameResults?.[idx];
                       // Merge priority: local unconfirmed > server confirmed > server default
                       if (localCell && localCell.trim() && !localCell.endsWith('_')) {
                         return localCell;
                       }
                       const chosen = serverCell || localCell || null;
                       if (debugLevel <= 5 && localCell && serverCell && localCell !== serverCell) {
                         console.log(`[RECALC MERGE] P${sp.rank} R${idx}: local="${localCell}" server="${serverCell}" → chose="${chosen}"`);
                       }
                       return chosen;
                     }
                   );
                   return {
                     ...sp,
                     nRating: localPlayer?.nRating !== undefined ? localPlayer.nRating : sp.nRating,
                     gameResults: mergedResults,
                   };
                 });

                // Add local-only players not on server (e.g., just-added players)
                for (const lp of playersRef.current) {
                  if (!serverPlayers.find((sp: PlayerData) => sp.rank === lp.rank)) {
                    mergePlayers.push(lp);
                  }
                }

                // Deduplicate merged players to prevent duplicate entries
                const beforeCount = mergePlayers.length;
                mergePlayers = deduplicatePlayers(mergePlayers);
                if (beforeCount !== mergePlayers.length) {
                  log('[RECALC]', `Deduplicated ${beforeCount} -> ${mergePlayers.length} players before recalc`);
                }

                log('[RECALC]', `Merged ${mergePlayers.length} players from server for recalc`);
             } else {
               log('[RECALC]', 'Server fetch failed during merge, using local players');
             }
           } catch (error) {
             log('[RECALC]', 'Error fetching server data during merge:', error);
           }
         }

        // Build fresh matches from merged UI state (no caching)
        const result = checkGameErrorsWithPlayers(mergePlayers);

        // If there are rank blocking errors, show alert and return early
        if (result.rankBlockingErrors && result.rankBlockingErrors.length > 0) {
          console.debug(`=== RECALC PAUSED === Rank blocking errors detected`);
          alert('Rank Errors:\n\n' + result.rankBlockingErrors.join('\n') + '\n\nPlease fix ranks before recalculating.');
          return true;
        }

        // If there are errors, show the error dialog and return early
        if (result.hasErrors && result.errors.length > 0) {
          if (shouldLog(5)) {
            console.debug(`\n=== RECALC PAUSED ===`);
            console.debug(
              `Found ${result.errors.length} errors - showing error dialog`,
            );
          }
          return true;
        }

        let matches: MatchData[] = result.matches;
        let playerResultsByMatch: Map<string, PlayerMatchResult[]> | undefined =
          result.playerResultsByMatch;

        if (shouldLog(3)) {
          console.debug(`\n=== RECALC START ===`);
          console.debug(`Matches to process: ${matches.length}`);
          let totalExisting = 0;
          for (const p of mergePlayers) {
            const filled = p.gameResults.filter((r) => r !== null && r !== "");
            totalExisting += filled.length;
          }
          console.debug(`Total existing game results: ${totalExisting}`);
        }

        if (shouldLog(2)) {
          console.debug(`[REPOPULATE] Starting repopulateGameResults (O(N*R)): ${mergePlayers.length} players x ${matches.length} matches`);
        }
        const processedPlayers = repopulateGameResults(
          mergePlayers,
          matches,
          31,
          playerResultsByMatch,
        );

        if (shouldLog(3)) {
          let totalAfterRepop = 0;
          for (const p of processedPlayers) {
            const filled = p.gameResults.filter((r) => r !== null && r !== "");
            totalAfterRepop += filled.length;
          }
          console.debug(`Total results after repopulation: ${totalAfterRepop}`);
        }

        if (shouldLog(3)) {
          console.debug('[RECALC_DEBUG] [ADMIN] === RECALC START ===');
          console.debug('[RECALC_DEBUG] [ADMIN] Input matches count:', matches.length);
          console.debug('[RECALC_DEBUG] [ADMIN] Input matches:', JSON.stringify(matches.map(m => ({p1:m.player1, p2:m.player2, p3:m.player3, p4:m.player4, s1:m.score1, s2:m.score2}))));
        }
        
        const calculatedPlayers = calculateRatings(processedPlayers, matches).players;
        const normalizedPlayers = normalizePlayersAttendance(normalizePlayersTrophy(calculatedPlayers));

        if (shouldLog(3)) {
          console.debug('[RECALC_DEBUG] [ADMIN] After calculateRatings + normalize:');
          for (const p of normalizedPlayers) {
            const filled = (p.gameResults || []).filter((r) => r && r.trim() && r.trim() !== '');
            if (filled.length > 0) {
              console.debug('[RECALC_DEBUG] [ADMIN] P' + p.rank + ' results:', filled.map((r, i) => 'R' + i + '=' + r));
            }
          }
        }

        // Lock all game results with "_" suffix to mark as confirmed
        const dedupedAdminPlayers = lockAndDeduplicate(normalizedPlayers);

        if (shouldLog(3)) {
          console.debug('[RECALC_DEBUG] [ADMIN] After locking:');
          for (const p of dedupedAdminPlayers) {
            const filled = (p.gameResults || []).filter((r) => r && r.trim() && r.trim() !== '');
            if (filled.length > 0) {
              console.debug('[RECALC_DEBUG] [ADMIN] P' + p.rank + ' locked:', filled.map((r, i) => 'R' + i + '=' + r));
            }
          }
        }
        if (shouldLog(3)) {
          console.debug('[RECALC_DEBUG] [ADMIN] === RECALC END ===');
        }

        // Save with waitForServer=true to wait for server confirmation
        (window as any).__ladder_setStatus?.('Saving to server...');
        log('[RECALC]', 'Saving to server...');
        const saveResult = await savePlayers(dedupedAdminPlayers, true);
        
        if (saveResult.success) {
          if (saveResult.serverSynced) {
            log('[RECALC]', '✓ Saved to server');
            clearLocalChangesFlag();
            clearPendingDeletes();
          } else {
            log('[RECALC]', '✓ Saved locally (server sync skipped)');
          }
        }
        if (saveResult.error) {
          log('[RECALC]', '⚠ Server save issue:', saveResult.error);
        }
        
        setPlayers(dedupedAdminPlayers);
        log('[RECALC]', 'Recalculate_Save complete');
        (window as any).__ladder_setStatus?.(null);
        return false;
      }

    // User mode: calculate locally, push full table to server, pull back fresh data
       log('[RECALC]', 'User mode - calculating locally and syncing with server');

       clearAllSaveStatus();

       // Use playersRef to get the latest players (including Enter Games mutations)
       const result = checkGameErrorsWithPlayers(playersRef.current);

      if (result.rankBlockingErrors && result.rankBlockingErrors.length > 0) {
        if (shouldLog(5)) {
          console.debug(`\n=== RECALC PAUSED === Rank blocking errors detected`);
        }
        alert('Rank Errors:\n\n' + result.rankBlockingErrors.join('\n') + '\n\nPlease fix ranks before recalculating.');
        return true;
      }

      if (result.hasErrors && result.errors.length > 0) {
        if (shouldLog(5)) {
          console.debug(`\n=== RECALC PAUSED ===`);
          console.debug(`Found ${result.errors.length} errors - showing error dialog`);
        }
        return true;
      }

      let matches: MatchData[] = result.matches;
      let playerResultsByMatch: Map<string, PlayerMatchResult[]> | undefined = result.playerResultsByMatch;

      if (shouldLog(3)) {
        console.debug(`\n=== RECALC START ===`);
        console.debug(`Matches to process: ${matches.length}`);
      }

   if (shouldLog(3)) {
      console.debug('[RECALC_DEBUG] === RECALC START ===');
      console.debug('[RECALC_DEBUG] Input matches count:', matches.length);
      console.debug('[RECALC_DEBUG] Input matches:', JSON.stringify(matches.map(m => ({p1:m.player1, p2:m.player2, p3:m.player3, p4:m.player4, s1:m.score1, s2:m.score2}))));
    }

  if (shouldLog(2)) {
       console.debug(`[REPOPULATE] Starting repopulateGameResults (O(N*R)): ${playersRef.current.length} players x ${matches.length} matches`);
     }
     const processedPlayers = repopulateGameResults(playersRef.current, matches, 31, playerResultsByMatch);
    
    if (shouldLog(3)) {
      console.debug('[RECALC_DEBUG] After repopulateGameResults:');
      for (const p of processedPlayers) {
        const filled = (p.gameResults || []).filter((r) => r && r.trim() && r.trim() !== '');
        if (filled.length > 0) {
          console.debug('[RECALC_DEBUG] P' + p.rank + ' results:', filled.map((r, i) => 'R' + i + '=' + r));
        }
      }
    }

    const calculatedPlayers = calculateRatings(processedPlayers, matches).players;
    const normalizedPlayers = normalizePlayersAttendance(normalizePlayersTrophy(calculatedPlayers));

    if (shouldLog(3)) {
      console.debug('[RECALC_DEBUG] After calculateRatings + normalize:');
      for (const p of normalizedPlayers) {
        const filled = (p.gameResults || []).filter((r) => r && r.trim() && r.trim() !== '');
        if (filled.length > 0) {
          console.debug('[RECALC_DEBUG] P' + p.rank + ' results:', filled.map((r, i) => 'R' + i + '=' + r));
        }
      }
    }

    // Lock all game results with "_" suffix to mark as confirmed
    const dedupedPlayers = lockAndDeduplicate(normalizedPlayers);

    if (shouldLog(3)) {
      console.debug('[RECALC_DEBUG] After locking:');
      for (const p of dedupedPlayers) {
        const filled = (p.gameResults || []).filter((r: string | null) => r && r.trim() && r.trim() !== '');
        if (filled.length > 0) {
          console.debug('[RECALC_DEBUG] P' + p.rank + ' locked:', filled.map((r, i) => 'R' + i + '=' + r));
        }
      }
    }
    if (shouldLog(3)) {
      console.debug('[RECALC_DEBUG] === RECALC END ===');
    }

    // Debug: log game results being saved
    console.debug('[RECALC_DEBUG_SAVE] Players being saved:', dedupedPlayers.map(p => ({ rank: p.rank, results: p.gameResults?.filter(r => r && r.trim()).map((r, i) => `R${i}=${r}`) || [] })));

    // Push full table to server
    (window as any).__ladder_setStatus?.('Saving to server...');
    log('[RECALC]', 'Pushing full table to server...');
    const userSaveResult = await savePlayers(dedupedPlayers, true);
    if (!userSaveResult.success) {
      log('[RECALC]', '⚠ Server rejected save:', userSaveResult.error);
      (window as any).__ladder_setStatus?.(null);
      alert('Server rejected save: ' + (userSaveResult.error || 'Unknown error') + '\n\nYour changes were saved locally but could not be synced to the server.');
      return false;
    }
    clearLocalChangesFlag();
    clearPendingDeletes();

// Pull fresh data back from server to ensure UI matches server exactly
        log('[RECALC]', 'Pulling fresh data from server...');
        try {
          const userSettings = loadUserSettings();
          const serverUrl = userSettings.server?.trim();

          if (serverUrl) {
            let pullPlayers: PlayerData[] = [];
            if (isMiniGameTitle(getProjectName())) {
              pullPlayers = await dataService.fetchMiniGamePlayers();
            } else {
              const response = await gatedFetch(`${serverUrl}/api/ladder`);
              if (response.ok) {
                const data = await response.json();
                pullPlayers = data.data?.players || [];
              }
            }
            console.debug('[RECALC_DEBUG_PULL] Server returned players:', pullPlayers.map(p => ({ rank: p.rank, results: p.gameResults?.filter(r => r && r.trim()).map((r, i) => `R${i}=${r}`) || [] })));
            if (pullPlayers && pullPlayers.length > 0) {
              let finalPlayers = normalizePlayersAttendance(normalizePlayersTrophy(pullPlayers));
              if (sortBy) {
                finalPlayers.sort(getSortComparator(sortBy));
              }
              console.debug('[RECALC_DEBUG_SET] Setting players after pull:', finalPlayers.map(p => ({ rank: p.rank, results: p.gameResults?.filter(r => r && r.trim()).map((r, i) => `R${i}=${r}`) || [] })));
              setPlayers(finalPlayers);
              log('[RECALC]', '✓ Synced with server - UI refreshed from server data');
            } else {
              console.debug('[RECALC_DEBUG_SET] No pull data, setting normalizedPlayers');
              setPlayers(normalizedPlayers);
            }
          } else {
            console.debug('[RECALC_DEBUG_SET] No server URL, setting normalizedPlayers');
            setPlayers(normalizedPlayers);
          }
} catch (_e) {
         console.debug('[RECALC_DEBUG_SET] Catch block, setting normalizedPlayers, error:', _e);
         setPlayers(normalizedPlayers);
        }

      log('[RECALC]', 'Recalculate_Save complete');
      (window as any).__ladder_setStatus?.(null);
      return false;
    };

  /**
   * Simple hash for comparing player data to detect real changes
   */
  const computePlayersHash = (ps: PlayerData[]): string => {
    return ps.map(p => `${p.rank}:${(p.gameResults || []).join('|')}`).join('::');
  };

  /**
   * Refresh players from server/storage
   * Called when polling detects data changes from other clients
   */
  const refreshPlayers = async (force: boolean = false) => {
    // Skip server refresh during Enter Games mode to prevent overwriting
    // local game result entries with stale server data
    if (isEnterGamesMode) {
      log('[REFRESH]', 'Skipped — Enter Games mode active');
      console.debug('[REFRESH_DEBUG] Skipped — Enter Games mode active, isRecalculating=', isRecalculating);
      return;
    }

    // In admin mode, skip server refresh when local data is pending confirmation
    // (e.g., file import or backup restore preview) — local data should win
    if (pendingImport || pendingRestore) {
      log('[REFRESH]', 'Skipped — pending confirmation dialog');
      return;
    }

    const refreshStart = performance.now();
    try {
      log('[REFRESH]', `Starting refresh, players.length=${players.length}, miniGameFile=${dataService.getMiniGameFile()}, lastHash=${lastRefreshHash.current?.slice(0, 12)}`);
      const localRanks = players.map(p => p.rank).join(',');
      log('[REFRESH]', `Local ranks: ${localRanks}`);

      const fetchStart = performance.now();
      const freshPlayers = await dataService.getPlayers();
      const fetchMs = performance.now() - fetchStart;

      if (freshPlayers && freshPlayers.length > 0) {
        const serverRanks = freshPlayers.map(p => p.rank).join(',');
        log('[REFRESH]', `getPlayers() returned ${freshPlayers.length} players, ranks: ${serverRanks} (fetch: ${fetchMs.toFixed(0)}ms)`);

        // Guard: skip if data hasn't actually changed (breaks SSE refresh loop)
        const hashStart = performance.now();
        const newHash = computePlayersHash(freshPlayers);
        const hashMs = performance.now() - hashStart;
        if (!force && newHash === lastRefreshHash.current) {
          log('[REFRESH]', `⊘ Data unchanged (hash=${newHash.slice(0, 12)}) — skipping setPlayers (hash: ${hashMs.toFixed(1)}ms)`);
          return;
        }
        lastRefreshHash.current = newHash;

        // Check if any local-only player would be lost
        const localOnly = players.filter(lp => !freshPlayers.find(sp => sp.rank === lp.rank));
        if (localOnly.length > 0) {
          const names = localOnly.map(p => `${p.firstName} ${p.lastName}`).join(', ');
          console.error(`[DEBUG REFRESH] !!! LOCAL PLAYERS WILL BE LOST: ${names}`);
          showToast(`⚠ ${localOnly.length} local player(s) not on server: ${names}`, 6000);
        }

        const mapStart = performance.now();
        const playersWithResults = freshPlayers.map((player: PlayerData) => ({
          ...player,
          gameResults: player.gameResults || [...DEFAULT_GAME_RESULTS],
        }));
        const mapMs = performance.now() - mapStart;

        // Dedup guard: prevent duplicate ranks from corrupting the UI
        const beforeDedup = playersWithResults.length;
        const dedupedPlayers = deduplicatePlayers(playersWithResults);
        if (beforeDedup !== dedupedPlayers.length) {
          console.error(`[REFRESH] DEDUP: removed ${beforeDedup - dedupedPlayers.length} duplicate players from refresh`);
        }

        if (sortBy) {
          dedupedPlayers.sort(getSortComparator(sortBy));
        }
        setPlayers(dedupedPlayers);
        const totalMs = performance.now() - refreshStart;

        log('[PERF REFRESH]', `✓ Set ${playersWithResults.length} players | total: ${totalMs.toFixed(0)}ms | fetch: ${fetchMs.toFixed(0)}ms | hash: ${hashMs.toFixed(1)}ms | map: ${mapMs.toFixed(1)}ms`);
      } else {
        log('[REFRESH]', 'No players found');
      }
    } catch (error) {
      log('[REFRESH]', '✗ Failed to refresh:', error);
    }
  };

  const fetchAvailableMiniGames = async () => {
    try {
      let files: string[] = [];
      // Use direct fetch if server configured (dataService may not be in SERVER mode yet)
      const sUrl = getServerUrl();
      if (sUrl) {
        const checkResp = await gatedFetch(`${sUrl}/api/ladder/mini-games/check`);
        if (checkResp.ok) {
          const checkData = await checkResp.json();
          files = checkData.data?.files || [];
        }
      } else {
        files = await dataService.checkMiniGameFiles();
      }
      setAvailableMiniGames(files);
      log('[MINI-GAMES]', `Available: ${files.join(', ') || '(none)'}`);
    } catch (error) {
      log('[MINI-GAMES]', 'Failed to fetch mini-game availability:', error);
    }
  };

  // Fetch available mini-games on mount
  useEffect(() => {
    fetchAvailableMiniGames();
  }, []);

  // Refresh available mini-games on SSE events (mini-game created/cleared/imported)
  useEffect(() => {
    const unsubscribe = dataService.subscribe(fetchAvailableMiniGames);
    return () => unsubscribe?.();
  }, [dataService]);

  // Expose refreshPlayers function to App.tsx
  useEffect(() => {
    if (onSetRefreshPlayersRef) {
      onSetRefreshPlayersRef(refreshPlayers);
    }
  }, [onSetRefreshPlayersRef, refreshPlayers]);

  const countNonBlankRounds = (): number => {
    let count = 0;
    for (const player of players) {
      const gameResults = player.gameResults || [];
      for (const result of gameResults) {
        if (result && result.trim() !== "") {
          count++;
        }
      }
    }
    return count;
  };

 /**
    * Parse game result to extract opponent rank and W/L for Round Robin view
    */
    function parseRoundRobinResult(resultStr: string | null, playerRank: number): { opponent: number; result: string } | null {
      if (!resultStr || resultStr.trim() === '') return null;
      const s = resultStr.replace(/_+$/, '').trim();
      if (!s) return null;

      // Round Robin is 1v1 only — skip 4-player games
      if (s.includes(':')) return null;

      // 2P, 2-result: "10WL11" — player 10 gets W/L, player 11 gets L/W
      const m2r = s.match(/(\d+)([WLDSH])([WLDSH])(\d+)/);
      if (m2r) {
        const [_, p1, res1, res2, p2] = m2r;
        const r1 = +p1, r2 = +p2;
        if (r1 === playerRank) return { opponent: r2, result: res1 + '/' + res2 };
        if (r2 === playerRank) {
          const invert = (r: string) => r === 'W' ? 'L' : r === 'L' ? 'W' : r;
          return { opponent: r1, result: invert(res1) + '/' + invert(res2) };
        }
        return null;
      }

      // 2P, 1-result: "12W13"
      const m1 = s.match(/(\d+)([WLDSH])(\d+)/);
      if (!m1) return null;
      const [_, r1, res, r2] = m1;
      const opp = +r1 === playerRank ? +r2 : +r1;
      const myRes = +r1 === playerRank ? res : (res === 'W' ? 'L' : res === 'L' ? 'W' : res);
      return { opponent: opp, result: myRes };
    }

    /**
     * Stable content key for Round Robin lookup — only changes when game
     * result strings actually differ, not on every setPlayers call.
     */
    const rrContentKey = useMemo(() =>
      players.map(p => p.rank + ':' + p.gameResults.join(',')).join('|'),
      [players]
    );

    /**
     * Memoized Round Robin lookup table: [rowPlayerRank][colPlayerRank] -> W/L
     * Only recomputes when game result content actually changes.
     */
    const rrLookup = useMemo(() => {
      const table: Record<number, Record<number, string | null>> = {};
      for (const player of players) {
        table[player.rank] = {};
        for (const gr of player.gameResults) {
          const parsed = parseRoundRobinResult(gr, player.rank);
          if (parsed) {
            table[player.rank][parsed.opponent] = parsed.result;
          }
        }
      }
      return table;
    }, [rrContentKey]);

   /**
    * Get display value for a game result cell
    * Adds "_" suffix if result is valid AND saved
    */
   const getCellDisplayValue = (playerRank: number, round: number, result: string | null): string => {
    if (!result || result.trim() === '') {
      return '';
    }
    
    // Check if result already has underscore (from server load)
    const hasExistingUnderscore = result.endsWith('_');
    
    // Remove existing underscore for processing
    const cleanResult = result.replace(/_+$/, '');
    
    if (cleanResult.trim() === '') {
      return '';
    }
    
    // Check if cell is saved via tracking OR already has underscore in data
    const isSaved = isCellSaved(playerRank, round) || hasExistingUnderscore;
    
    // Add underscore suffix if saved
    return isSaved ? cleanResult + '_' : cleanResult;
  };

  const findFirstEmptyCell = (): { playerRank: number; round: number } | null => {
    for (const player of players) {
      for (let r = 0; r < 31; r++) {
        const result = player.gameResults?.[r] || '';
        if (!result || result.trim() === '') {
          return { playerRank: player.rank, round: r };
        }
      }
    }
    return null;
  };

  const handleCorrectionSubmit = (correctedString: string) => {
    // Mark local changes if we're in server down mode
    if (isServerDownMode()) {
      markLocalChanges();
    }

    // In walkthrough mode, handle clearing cells without pendingPlayers
    if (isWalkthrough && entryCell) {
      if (!correctedString.trim()) {
        // Clear the cell in players data
        const updatedPlayers = players.map((p) => {
          if (p.rank === entryCell.playerRank) {
            const newGameResults = [...(p.gameResults || [])];
            newGameResults[entryCell.round] = "";
            return { ...p, gameResults: newGameResults };
          }
          return { ...p };
        });
        setPlayers(updatedPlayers);

        // Advance to next cell or close dialog
        if (walkthroughIndex < getNonBlankCells().length - 1) {
          const newIndex = walkthroughIndex + 1;
          setWalkthroughIndex(newIndex);
          const cell = getNonBlankCells()[newIndex];
          if (cell) {
            setEntryCell({ playerRank: cell.playerRank, round: cell.round });
          }
        } else {
          setIsWalkthrough(false);
        }
      }
      return;
    }

    if (!pendingPlayers || !pendingMatches) return;
    // In recalculate mode, use entryCell or walkthroughErrors since currentError is null
    if (!currentError && !entryCell) return;

   // Handle empty string from "Clear Cell" - treat as valid (no result)
    if (!correctedString.trim()) {
      const updatedPlayers = players.map(p =>
        entryCell && p.rank === entryCell.playerRank
          ? { ...p, gameResults: [...p.gameResults].map((r, i) => i === entryCell!.round ? "" : r) }
          : p
      );
      const pendingUpdatedPlayers = pendingPlayers.map(p =>
        entryCell && p.rank === entryCell.playerRank
          ? { ...p, gameResults: [...p.gameResults].map((r, i) => i === entryCell!.round ? "" : r) }
          : p
      );

      setPlayers(updatedPlayers);
      setPendingPlayers(pendingUpdatedPlayers);
      latestPendingPlayersRef.current = pendingUpdatedPlayers;

      // Extract fresh matches from corrected players
      const { matches: freshMatchesEmpty, playerResultsByMatch: freshResultsByMatchEmpty } = processGameResults(pendingUpdatedPlayers, 31);
      setPendingMatches(freshMatchesEmpty);
      setPendingPlayerResultsByMatch(freshResultsByMatchEmpty);

      // Remove this error from the walkthrough errors list
      const newWalkthroughErrors = walkthroughErrors.filter(
        (error) =>
          !(
            error.playerRank === entryCell?.playerRank &&
            error.resultIndex === entryCell?.round
          ),
      );
      setWalkthroughErrors(newWalkthroughErrors);

      if (newWalkthroughErrors.length > 0) {
        // Find position of current error in original list, then use same index in filtered list
        let currentIndex = -1;
        for (let i = 0; i < walkthroughErrors.length; i++) {
          if (
            walkthroughErrors[i].playerRank === entryCell?.playerRank &&
            walkthroughErrors[i].resultIndex === entryCell?.round
          ) {
            currentIndex = i;
            break;
          }
        }

        // Use currentIndex (or 0 if we're at the end) as the new index in filtered list
        const newIndex =
          currentIndex < newWalkthroughErrors.length
            ? currentIndex
            : newWalkthroughErrors.length - 1;

        const nextError = newWalkthroughErrors[newIndex];
        if (nextError) {
          setWalkthroughIndex(newIndex);
          setCurrentError(nextError);
          setEntryCell({
            playerRank: nextError.playerRank,
            round: nextError.resultIndex,
          });
        } else {
          completeRatingCalculation(pendingUpdatedPlayers, freshMatchesEmpty);
        }
      } else {
        completeRatingCalculation(pendingUpdatedPlayers, freshMatchesEmpty);
      }
      return;
    }

    const validation = updatePlayerGameData(correctedString, true);

    if (!validation.isValid) {
      const errorCode = Math.abs(validation.error || 3);
      console.debug('[submitCorrection] Invalid format:', {
        input: correctedString,
        errorCode,
        parsedPlayers: validation.parsedPlayersList,
        parsedScores: validation.parsedScoreList,
      });
      alert(`Invalid format: ${getValidationErrorMessage(errorCode)}`);
      return;
    }

    const updatedPlayers = players.map(p => {
      if (entryCell && p.rank === entryCell.playerRank) {
        const newGr = [...p.gameResults];
        newGr[entryCell.round] = correctedString + "_";
        return { ...p, gameResults: newGr };
      }
      return p;
    });
    const pendingUpdatedPlayers = pendingPlayers.map(p => {
      if (entryCell && p.rank === entryCell.playerRank) {
        const newGr = [...p.gameResults];
        newGr[entryCell.round] = correctedString + "_";
        return { ...p, gameResults: newGr };
      }
      return p;
    });

    // Remove this error from the walkthrough errors list (match both playerRank and resultIndex)
    const currentPlayerRank = entryCell?.playerRank ?? -1;
    const currentResultIndex = entryCell?.round ?? -1;
    const newWalkthroughErrors = walkthroughErrors.filter(
      (error) =>
        !(
          error.playerRank === currentPlayerRank &&
          error.resultIndex === currentResultIndex
        ),
    );

    setPlayers(updatedPlayers);
    setPendingPlayers(pendingUpdatedPlayers);
    latestPendingPlayersRef.current = pendingUpdatedPlayers;
    setCurrentError(null);
    setWalkthroughErrors(newWalkthroughErrors);
    // setEntryCell(null); // Removed to maintain highlighting during recalculation

    // Extract fresh matches from corrected players so new results are included
    const { matches: freshMatches, playerResultsByMatch: freshResultsByMatch } = processGameResults(pendingUpdatedPlayers, 31);
    setPendingMatches(freshMatches);
    setPendingPlayerResultsByMatch(freshResultsByMatch);

    // After correction: move to next error or complete if recalculation mode
    if (isRecalculating) {
      if (newWalkthroughErrors.length > 0) {
        // Find the correct index after filtering - adjust for removed error
        const currentIndex = walkthroughIndex;
        const adjustedIndex = Math.min(
          currentIndex,
          newWalkthroughErrors.length - 1,
        );
        const nextError = newWalkthroughErrors[adjustedIndex];
        if (nextError) {
          setWalkthroughIndex(adjustedIndex);
          setCurrentError(nextError);
          setEntryCell({
            playerRank: nextError.playerRank,
            round: nextError.resultIndex,
          });
        } else {
          completeRatingCalculation(pendingUpdatedPlayers, freshMatches);
        }
      } else {
        completeRatingCalculation(pendingUpdatedPlayers, freshMatches);
      }
    } else if (newWalkthroughErrors.length === 0) {
      completeRatingCalculation(pendingUpdatedPlayers, freshMatches);
    }
  };

  const handleCorrectionCancel = () => {
    if (shouldLog(10)) {
      console.debug(">>> [BUTTON PRESSED] Cancel");
    }

    // Clear pending New Day flag since user is cancelling
    clearPendingNewDay();

    // If we have pendingPlayers with corrections, complete the calculation first
    // Use the ref to get the latest updated players (not the stale state)
    if (latestPendingPlayersRef.current && pendingMatches) {
      completeRatingCalculation(latestPendingPlayersRef.current);
    } else if (pendingPlayers && pendingMatches) {
      completeRatingCalculation(pendingPlayers);
    }
    setCurrentError(null);
    setIsRecalculating(false);
    setPendingPlayers(null);
    setPendingMatches(null);
    setWalkthroughErrors([]);
    setWalkthroughIndex(0);
    setEntryCell(null);
    setTempGameResult(null);
  };

  const completeRatingCalculation = async (usePendingPlayers?: PlayerData[], useMatches?: MatchData[]) => {
    const playersToUse = usePendingPlayers || pendingPlayers;
    const matchesToUse = useMatches || pendingMatches;
    if (!playersToUse || !matchesToUse) return;

    const processedPlayers = repopulateGameResults(
      playersToUse,
      matchesToUse,
      31,
      pendingPlayerResultsByMatch || undefined,
    );
    let calculatedPlayers = calculateRatings(processedPlayers, matchesToUse).players;

    // Check for pending New Day operation
    const pendingNewDayJson = getPendingNewDay();
    if (pendingNewDayJson) {
      console.debug(
        `>>> [COMPLETE CALC] Pending New Day detected: ${pendingNewDayJson}`,
      );
      try {
        const pendingNewDay = JSON.parse(pendingNewDayJson);
        const reRank = pendingNewDay.reRank === true;
        console.debug(`>>> [NEW DAY] Processing with reRank=${reRank}`);

        // Get current title and determine next title for mini-games
        const currentTitle = getProjectName();
        const nextTitle = getNextTitle(currentTitle);

        // Fix rank issues before New Day transformations
        let playersToTransform = normalizePlayersTrophy(calculatedPlayers);
          if (reRank) {
              playersToTransform = fixPlayerRanks(playersToTransform);
            }
        // Apply New Day transformations
        const finalPlayers = processNewDayTransformations(
          playersToTransform,
          reRank,
        );

        calculatedPlayers = finalPlayers;

        await savePlayers(finalPlayers);
        setProjectNameStorage(nextTitle);
        clearPendingNewDay();
        clearSettings();

        if (shouldLog(10)) {
          console.debug(
            `New Day complete - Title: ${nextTitle}, ReRank: ${reRank}`,
          );
        }

        setPlayers(finalPlayers);
        setPendingPlayers(null);
        setPendingMatches(null);
        setWalkthroughErrors([]);
        setWalkthroughIndex(0);
        setCurrentError(null);
        setEntryCell(null);
        setIsRecalculating(false);

         // Reload to apply changes
          window.location.reload();
          return false;
        } catch (err) {
        console.error("Failed to process pending New Day:", err);
        clearPendingNewDay();
      }
    }

    setPlayers(calculatedPlayers);
    await savePlayers(calculatedPlayers);

    setPendingPlayers(null);
    setPendingMatches(null);
    setWalkthroughErrors([]);
    setWalkthroughIndex(0);
    setCurrentError(null);
    setEntryCell(null);
    setIsRecalculating(false);
    if (shouldLog(10)) {
      console.debug("Rating calculation complete");
    }
  };

  const handleWalkthroughNext = () => {
    console.debug(`>>> [BUTTON PRESSED] Walkthrough Next (recalc) [index ${walkthroughIndex} → ${walkthroughIndex + 1}]`);
    if (walkthroughIndex < walkthroughErrors.length - 1) {
      setWalkthroughIndex(walkthroughIndex + 1);
      setEntryCell({
        playerRank: walkthroughErrors[walkthroughIndex + 1]?.playerRank,
        round: walkthroughErrors[walkthroughIndex + 1]?.resultIndex,
      });
    } else {
      completeRatingCalculation();
    }
  };

  const handleWalkthroughPrev = () => {
    console.debug(`>>> [BUTTON PRESSED] Walkthrough Prev (recalc) [index ${walkthroughIndex} → ${walkthroughIndex - 1}]`);
    if (walkthroughIndex > 0) {
      setWalkthroughIndex(walkthroughIndex - 1);
    }
  };

  const getNonBlankCells = (): { playerRank: number; round: number }[] => {
    const cells: { playerRank: number; round: number }[] = [];
    for (let playerIdx = 0; playerIdx < players.length; playerIdx++) {
      const player = players[playerIdx];
      const gameResults = player?.gameResults ?? [];
      if (gameResults.length === 0) continue;
      for (let roundIdx = 0; roundIdx < gameResults.length; roundIdx++) {
        const result = gameResults[roundIdx];
        if (result !== null && result !== undefined && result.trim() !== "") {
          cells.push({ playerRank: player.rank, round: roundIdx });
        }
      }
    }
    return cells;
  };

const handleWalkthroughNextForReview = () => {
    console.debug(`>>> [BUTTON PRESSED] Walkthrough Next (review) [index ${walkthroughIndex} → ${walkthroughIndex + 1}]`);
    if (isWalkthrough && walkthroughIndex < getNonBlankCells().length - 1) {
      const newIndex = walkthroughIndex + 1;
      setWalkthroughIndex(newIndex);
      // Update entryCell to highlight the new cell
      const nextCell = getNonBlankCells()[newIndex];
      console.debug(`[WALKTHROUGH NAV] Next → cell #${newIndex + 1}: rank=${nextCell?.playerRank}, round=${nextCell?.round}`);
      if (nextCell) {
        setEntryCell({ playerRank: nextCell.playerRank, round: nextCell.round });
      }
    } else {
      setIsWalkthrough(false);
    }
  };

  const handleWalkthroughPrevForReview = () => {
    console.debug(`>>> [BUTTON PRESSED] Walkthrough Prev (review) [index ${walkthroughIndex} → ${walkthroughIndex - 1}]`);
    if (isWalkthrough && walkthroughIndex > 0) {
      const newIndex = walkthroughIndex - 1;
      setWalkthroughIndex(newIndex);
      const prevCell = getNonBlankCells()[newIndex];
      console.debug(`[WALKTHROUGH NAV] Prev → cell #${newIndex + 1}: rank=${prevCell?.playerRank}, round=${prevCell?.round}`);
      if (prevCell) {
        setEntryCell({ playerRank: prevCell.playerRank, round: prevCell.round });
      }
    }
  };

  const clearCurrentCell = () => {
    console.debug(`>>> [BUTTON PRESSED] Clear Cell [${entryCell?.playerRank}:${entryCell?.round}]`);
    if (!entryCell) return;

    // Mark local changes if we're in server down mode
    if (isServerDownMode()) {
      markLocalChanges();
    }

    // Get the value of the cell being cleared (strip trailing underscore for comparison)
    const playerToClear = players.find((p) => p.rank === entryCell.playerRank);
    const rawCellValue = playerToClear?.gameResults?.[entryCell.round] || "";
    const cellValue = rawCellValue.replace(/_+$/, ""); // Strip trailing underscores

    console.debug(`>>> [CLEAR CELL DEBUG] Cell: ${entryCell.playerRank}:${entryCell.round}, Raw: "${rawCellValue}", Value: "${cellValue}"`);

    // Guard: don't process empty cells — just return silently
    if (cellValue === "") {
      console.debug(`>>> [CLEAR CELL DEBUG] Cell is already empty, skipping`);
      return;
    }

    // Find all cells with the same value across all players (ignoring trailing underscores).
    // This is intentional: duplicate game result strings (e.g., "5W3") in different rounds
    // typically indicate a data entry error where the same game was recorded multiple times.
    // Clearing all matching cells is a deduplication feature, not a bug.
    const cellsToClear: { playerRank: number; round: number }[] = [];
    
    for (const player of players) {
      if (!player.gameResults) continue;
      
      for (let r = 0; r < player.gameResults.length; r++) {
        const cellValueNormalized = player.gameResults[r]?.replace(/_+$/, "") || "";
        if (cellValueNormalized === cellValue && cellValue !== "") {
          cellsToClear.push({ playerRank: player.rank, round: r });
        }
      }
    }

    console.debug(`>>> [CLEAR CELL DEBUG] Found ${cellsToClear.length} matching cells to clear`);

    // If no matches found but cell has content, debug and force-clear at least the current cell
    if (cellsToClear.length === 0 && cellValue !== "") {
      console.debug(`>>> [CLEAR CELL DEBUG] No matches found for "${cellValue}", forcing clear of current cell only`);
      cellsToClear.push({ playerRank: entryCell.playerRank, round: entryCell.round });
    }

    // Clear all matching cells
    const updatedPlayers = players.map((p) => {
      const newGameResults = [...(p.gameResults || [])];
      let modified = false;
      
      for (const cell of cellsToClear) {
        if (cell.playerRank === p.rank) {
          const currentValue = newGameResults[cell.round] || "";
          const currentValueNormalized = currentValue.replace(/_+$/, "");
          if (currentValueNormalized === cellValue) {
            newGameResults[cell.round] = "";
            modified = true;
          }
        }
      }
      
      return modified ? { ...p, gameResults: newGameResults } : p;
    });
    
    setPlayers(updatedPlayers);
    if (debouncedClearTimer.current) {
      clearTimeout(debouncedClearTimer.current);
    }
    debouncedClearTimer.current = setTimeout(() => {
      savePlayers(playersRef.current).catch((err: Error) => {
        console.error("Failed to save cleared cell:", err);
        showToast("Save failed — cleared cell may not persist", 4000);
      });
    }, 300);

    // Log how many cells were cleared
    if (cellsToClear.length > 1) {
      console.debug(`>>> [CLEAR CELL] Cleared ${cellsToClear.length} matching cells with value "${cellValue}"`);
    }

    // Remove all errors for cleared cells from walkthrough
    if (walkthroughErrors.length > 0) {
      const newWalkthroughErrors = walkthroughErrors.filter(
        (error) => !cellsToClear.some((cell) => 
          error.playerRank === cell.playerRank && error.resultIndex === cell.round
        ),
      );
      setWalkthroughErrors(newWalkthroughErrors);

      if (newWalkthroughErrors.length > 0) {
        const clampedIndex = Math.min(walkthroughIndex, newWalkthroughErrors.length - 1);
        const nextError = newWalkthroughErrors[clampedIndex];
        setWalkthroughIndex(clampedIndex);
        setCurrentError(nextError);
        setEntryCell({
          playerRank: nextError.playerRank,
          round: nextError.resultIndex,
        });
      } else {
        setCurrentError(null);
        setIsRecalculating(false);
      }
    }

    // Update entryCell for walkthrough review mode — compute from updatedPlayers
    // (getNonBlankCells() reads stale React state, so we compute inline)
    if (isWalkthrough) {
      const newCells: { playerRank: number; round: number }[] = [];
      for (const player of updatedPlayers) {
        const gameResults = player.gameResults ?? [];
        for (let r = 0; r < gameResults.length; r++) {
          const val = gameResults[r];
          if (val && val.trim() !== "") {
            newCells.push({ playerRank: player.rank, round: r });
          }
        }
      }
      const clampedIndex = Math.min(walkthroughIndex, newCells.length - 1);
      if (clampedIndex >= 0) {
        setWalkthroughIndex(clampedIndex);
        const currentCell = newCells[clampedIndex];
        setEntryCell({ playerRank: currentCell.playerRank, round: currentCell.round });
        console.debug(`[CLEAR CELL] Updated entryCell to walkthrough cell #${clampedIndex + 1}: rank=${currentCell.playerRank}, round=${currentCell.round}`);
      } else {
        setIsWalkthrough(false);
        console.debug(`[CLEAR CELL] No more non-blank cells — exiting walkthrough`);
      }
    } else {
      // Normal mode: move to next non-blank cell after clearing
      const newCells: { playerRank: number; round: number }[] = [];
      for (const player of updatedPlayers) {
        const gameResults = player.gameResults ?? [];
        for (let r = 0; r < gameResults.length; r++) {
          const val = gameResults[r];
          if (val && val.trim() !== "") {
            newCells.push({ playerRank: player.rank, round: r });
          }
        }
      }
      if (newCells.length > 0) {
        setEntryCell({ playerRank: newCells[0].playerRank, round: newCells[0].round });
        console.debug(`[CLEAR CELL] Moved entryCell to first non-blank: rank=${newCells[0].playerRank}, round=${newCells[0].round}`);
      } else {
        setEntryCell(null);
        console.debug(`[CLEAR CELL] No non-blank cells — cleared entryCell`);
      }
    }
  };

  const handleTeleport = async (targetLadder: string, resultString: string) => {
    console.debug(`>>> [TELEPORT] Starting teleport to ${targetLadder}`);
    if (!entryCell || !resultString.trim()) {
      console.debug(`>>> [TELEPORT] No entry cell or empty input, aborting`);
      return;
    }

    setIsTeleporting(true);

    try {
      // Parse the result string to get player ranks
      const parsed = updatePlayerGameData(resultString.trim().replace(/_$/, ""), true);
      if (!parsed.isValid) {
        console.debug(`>>> [TELEPORT] Invalid result string, aborting`);
        setIsTeleporting(false);
        return;
      }

      const playerRanks = [
        parsed.parsedPlayer1Rank || 0,
        parsed.parsedPlayer2Rank || 0,
        parsed.parsedPlayer3Rank || 0,
        parsed.parsedPlayer4Rank || 0,
      ].filter((r): r is number => r > 0);

      console.debug(`>>> [TELEPORT] Player ranks in result: ${playerRanks.join(', ')}`);

      // Step 1: Clear all matching cells in current ladder
      const cellValue = resultString.trim().replace(/_+$/, "");
      if (cellValue) {
        const cellsToClear: { playerRank: number; round: number }[] = [];
        for (const player of players) {
          if (!player.gameResults) continue;
          for (let r = 0; r < player.gameResults.length; r++) {
            const normalized = player.gameResults[r]?.replace(/_+$/, "") || "";
            if (normalized === cellValue) {
              cellsToClear.push({ playerRank: player.rank, round: r });
            }
          }
        }
        if (cellsToClear.length > 0) {
          const clearedPlayers = players.map((p) => {
            const newResults = [...(p.gameResults || [])];
            let modified = false;
            for (const cell of cellsToClear) {
              if (cell.playerRank === p.rank) {
                const normalized = (newResults[cell.round] || "").replace(/_+$/, "");
                if (normalized === cellValue) {
                  newResults[cell.round] = "";
                  modified = true;
                }
              }
            }
            return modified ? { ...p, gameResults: newResults } : p;
          });
          setPlayers(clearedPlayers);
          await dataService.savePlayers(clearedPlayers);
          console.debug(`>>> [TELEPORT] Cleared ${cellsToClear.length} matching cells in source ladder`);
        }
      }

      // Step 2: Switch to target ladder
      const targetIsMiniGame = isMiniGameTitle(targetLadder);
      let targetPlayersWithResults: PlayerData[];

      if (targetIsMiniGame && onTitleSwitch) {
        // Mini-game target
        const fileName = titleToFileName(targetLadder);
        const existingFiles = await dataService.checkMiniGameFiles();

        if (!existingFiles.includes(fileName)) {
          console.debug(`>>> [TELEPORT] Target mini-game file ${fileName} doesn't exist, aborting`);
          setIsTeleporting(false);
          return;
        }

        const allowed = await onTitleSwitch(targetLadder);
        if (!allowed) {
          console.debug(`>>> [TELEPORT] Title switch not allowed, aborting`);
          setIsTeleporting(false);
          return;
        }

        setProjectName(targetLadder);
        setProjectNameStorage(targetLadder);

        dataService.setMiniGameFile(fileName);
        const targetPlayers = await dataService.fetchMiniGamePlayers();
        targetPlayersWithResults = targetPlayers.map((p: PlayerData) => ({
          ...p,
          gameResults: p.gameResults || [...DEFAULT_GAME_RESULTS],
        }));
        setPlayers(targetPlayersWithResults);
        console.debug(`>>> [TELEPORT] Switched to ${targetLadder} with ${targetPlayersWithResults.length} players`);
      } else if (!targetIsMiniGame && onTitleSwitch) {
        // Club ladder target
        const allowed = await onTitleSwitch(targetLadder);
        if (!allowed) {
          console.debug(`>>> [TELEPORT] Title switch not allowed, aborting`);
          setIsTeleporting(false);
          return;
        }

        setProjectName(targetLadder);
        setProjectNameStorage(targetLadder);
        dataService.setMiniGameFile(null);

        const targetPlayers = await dataService.getPlayers();
        targetPlayersWithResults = targetPlayers.map((p: PlayerData) => ({
          ...p,
          gameResults: p.gameResults || [...DEFAULT_GAME_RESULTS],
        }));
        setPlayers(targetPlayersWithResults);
        console.debug(`>>> [TELEPORT] Switched to club ladder ${targetLadder} with ${targetPlayersWithResults.length} players`);
      } else {
        console.debug(`>>> [TELEPORT] Invalid target or no switch handler, aborting`);
        setIsTeleporting(false);
        return;
      }

      // Step 3: Find next empty round for each player and fill result
      const updatedTargetPlayers = targetPlayersWithResults.map((player) => {
        if (!playerRanks.includes(player.rank)) return player;

        // Find next empty round for this player
        let nextEmptyRound = -1;
        const results = player.gameResults || [];
        for (let r = 0; r < results.length; r++) {
          const cellVal = results[r];
          if (!cellVal || cellVal.trim() === "") {
            nextEmptyRound = r;
            break;
          }
        }

        if (nextEmptyRound === -1) {
          console.debug(`>>> [TELEPORT] No empty round for player ${player.rank}, skipping`);
          return player;
        }

        const newResults = [...(player.gameResults || [])];
        newResults[nextEmptyRound] = cellValue;
        console.debug(`>>> [TELEPORT] Filled player ${player.rank} at round ${nextEmptyRound + 1} with "${cellValue}"`);
        return { ...player, gameResults: newResults };
      });

      setPlayers(updatedTargetPlayers);
      await dataService.savePlayers(updatedTargetPlayers);
      console.debug(`>>> [TELEPORT] Saved ${updatedTargetPlayers.length} players to ${targetLadder}`);

      // Step 4: Set entryCell to first filled player's round for review
      const firstPlayerRank = playerRanks[0];
      const firstTargetPlayer = updatedTargetPlayers.find((p) => p.rank === firstPlayerRank);
      if (firstTargetPlayer) {
        let filledRound = -1;
        for (let r = 0; r < (firstTargetPlayer.gameResults?.length || 31); r++) {
          if (firstTargetPlayer.gameResults?.[r] === cellValue) {
            filledRound = r;
            break;
          }
        }
        if (filledRound >= 0) {
          setEntryCell({ playerRank: firstPlayerRank, round: filledRound });
        }
      }

      console.debug(`>>> [TELEPORT] Complete! Result moved to ${targetLadder}`);
    } catch (error) {
      console.error(`>>> [TELEPORT] Error:`, error);
    } finally {
      setIsTeleporting(false);
    }
  };

  const handleGameEntrySubmit = (correctedString: string) => {
    if (shouldLog(3)) console.debug('[3]DEBUG-TRACE] === handleGameEntrySubmit ENTRY === correctedString="' + correctedString + '" entryCell=' + JSON.stringify(entryCell));
    if (!entryCell) return;

    const parsedResult = updatePlayerGameData(
      correctedString.replace(/_$/, ""),
      true,
    );

    if (parsedResult.isValid) {
      // Mark local changes if we're in server down mode
      if (isServerDownMode()) {
        markLocalChanges();
      }

      setPlayers((prevPlayers) => {
        const player = prevPlayers.find((p) => p.rank === entryCell.playerRank);
        if (!player) return prevPlayers;

        // Remove underscore when saving from edit dialog
        const valueToSave = (
          parsedResult.resultString || correctedString
        ).replace(/_$/, "");
        if (shouldLog(3)) console.debug('[3]DEBUG-TRACE] handleGameEntrySubmit SAVE: valueToSave="' + valueToSave + '" correctedString="' + correctedString + '" parsedResult.resultString="' + parsedResult.resultString + '"');

        const newGameResults = [...player.gameResults];
        newGameResults[entryCell.round] = valueToSave;

        const updatedPlayers = prevPlayers.map((p) =>
          p.rank === entryCell.playerRank
            ? { ...p, gameResults: newGameResults }
            : p,
        );

        dataService.savePlayers(updatedPlayers).catch((err) => {
          console.error("Failed to save game entry:", err);
          showToast("Save failed — game entry may not persist", 4000);
        });
        if (shouldLog(3)) console.debug('[3]DEBUG-TRACE] handleGameEntrySubmit setPlayers DONE: playerRank=' + entryCell.playerRank + ' round=' + entryCell.round + ' savedValue="' + valueToSave + '"');
        return updatedPlayers;
      });
    }

    // Check for pending paste results and continue filling cells
    const pasteResults = (window as any)?.__pasteResults;
    if (
      pasteResults &&
      Array.isArray(pasteResults) &&
      pasteResults.length > 1
    ) {
      if (shouldLog(10)) {
        console.debug(
          `>>> [PASTE CONTINUE] ${pasteResults.length - 1} results remaining`,
        );
      }

      // Remove first result (just used)
      const remaining = pasteResults.slice(1);
      (window as any).__pasteResults = remaining;

      // Find next empty cell starting from current position
      let foundCell: { playerRank: number; round: number } | null = null;
      const startRank = entryCell.playerRank;
      const startRound = entryCell.round + 1;

      for (let rank = startRank; rank <= players.length; rank++) {
        const player = players.find((p) => p.rank === rank);
        if (!player) continue;

        // If this is the starting rank, start from next round
        const startR = rank === startRank ? startRound : 0;

        for (let round = startR; round < 31; round++) {
          const cellValue = player.gameResults[round];
          if (!cellValue || cellValue.trim() === "") {
            foundCell = { playerRank: rank, round };
            if (shouldLog(3)) {
              console.debug(
                `>>> [PASTE CONTINUE] Found empty cell at Rank ${rank}, Round ${round + 1}`,
              );
            }
            break;
          }
        }
        if (foundCell) break;
      }

      // If no more cells found from current position, search from beginning
      if (!foundCell) {
        for (let rank = 1; rank <= players.length; rank++) {
          const player = players.find((p) => p.rank === rank);
          if (!player) continue;

          for (let round = 0; round < 31; round++) {
            const cellValue = player.gameResults[round];
            if (!cellValue || cellValue.trim() === "") {
              foundCell = { playerRank: rank, round };
              if (shouldLog(3)) {
                console.debug(
                  `>>> [PASTE CONTINUE] Found empty cell at Rank ${rank}, Round ${round + 1}`,
                );
              }
              break;
            }
          }
          if (foundCell) break;
        }
      }

      // Open dialog for next cell with next result
      if (foundCell && remaining.length > 0) {
        // Don't clear entryCell yet - will open next cell after brief delay
        setTimeout(() => {
          setEntryCell(null);
          setTempGameResult(null);
          setEntryCell(foundCell);
          setTempGameResult({
            playerRank: foundCell.playerRank,
            round: foundCell.round,
            resultString: remaining[0],
            parsedPlayer1Rank: 0,
            parsedPlayer2Rank: 0,
          });
          if (shouldLog(10)) {
            console.debug(
              `>>> [PASTE CONTINUE] Opening cell with result: "${remaining[0]}"`,
            );
          }
        }, 100);
        return;
      } else {
        // No more empty cells or results - clear the queue
        (window as any).__pasteResults = undefined;
        if (shouldLog(10)) {
          console.debug(`>>> [PASTE CONTINUE] All results pasted!`);
        }
      }
    } else {
      (window as any).__pasteResults = undefined;
    }

    setEntryCell(null);
    setTempGameResult(null);
  };

  const handleUpdatePlayerData = (
    playerRank: number,
    roundIndex: number,
    resultString: string,
  ) => {
    const parsedResult = updatePlayerGameData(
      resultString.replace(/_$/, ""),
      true,
    );
    if (parsedResult.isValid) {
      setTempGameResult({
        playerRank,
        round: roundIndex,
        resultString: parsedResult.resultString || resultString,
        parsedPlayer1Rank: parsedResult.parsedPlayer1Rank || 0,
        parsedPlayer2Rank: parsedResult.parsedPlayer2Rank || 0,
      });
    }
  };

  const Chess_Compare = (
    Row1: PlayerData,
    Row2: PlayerData,
    sortType: "last" | "first",
    _col_sel: number,
  ) => {
    const result1 = sortType === "last" ? Row1.lastName : Row1.firstName;
    const result2 = sortType === "last" ? Row2.lastName : Row2.firstName;

    if (result1 === "" || result1 === null) {
      return 1;
    }

    if (result2 === "" || result2 === null) {
      return -1;
    }

    if (result1 > result2) {
      return 1;
    }

    if (result1 < result2) {
      return -1;
    }

    return 0;
  };

  const getSortComparator = (
    sortMethod: "rank" | "nRating" | "rating" | "byLastName" | "byFirstName",
  ): (a: PlayerData, b: PlayerData) => number => {
    return (a, b) => {
      if (sortMethod === "rank") {
        return a.rank - b.rank;
      } else if (sortMethod === "nRating") {
        return compareByPseudoRating(a, b, p => (p.nRating && p.nRating !== 0) ? p.nRating : p.rating);
      } else if (sortMethod === "rating") {
        return compareByPseudoRating(a, b, p => p.rating || 0);
      } else if (sortMethod === "byLastName") {
        const resultA = a.lastName || "";
        const resultB = b.lastName || "";
        if (resultA && !resultB) return 1;
        if (!resultA && resultB) return -1;
        if (!resultA && !resultB) return 0;
        if (resultA < resultB) return -1;
        if (resultA > resultB) return 1;
        return 0;
      } else if (sortMethod === "byFirstName") {
        const resultA = a.firstName || "";
        const resultB = b.firstName || "";
        if (resultA && !resultB) return 1;
        if (!resultA && resultB) return -1;
        if (!resultA && !resultB) return 0;
        if (resultA < resultB) return -1;
        if (resultA > resultB) return 1;
        return 0;
      }
      return 0;
    };
  };

  const handleSort = (
    sortMethod: "rank" | "nRating" | "rating" | "byLastName" | "byFirstName",
  ) => {
    setSortBy(sortMethod);

    const playersWithResults = players.map((player) => ({
      ...player,
      gameResults: player.gameResults || [...DEFAULT_GAME_RESULTS],
    }));

    playersWithResults.sort(getSortComparator(sortMethod));

    setPlayers([...playersWithResults]);
    savePlayers(playersWithResults).catch((err) => {
      console.error("Failed to save sorted players:", err);
      showToast("Save failed — sort order may not persist", 4000);
    });
  };
  const handleFileAction = (action: "load" | "export") => {
    if (shouldLog(10)) {
      console.debug(`>>> [MENU ACTION] ${action}`);
    }
    switch (action) {
      case "load":
        if (isMiniGameTitle(getProjectName())) {
          if (!window.confirm(
            "Loading a file would corrupt mini-game data. If you need to load for a new tournament, clear mini-games in settings first"
          )) {
            return;
          }
        }
        fileInputRef.current?.click();
        break;
      case "export":
        exportPlayers();
        break;
    }
  };

  const handleSetZoom = (level: "50%" | "70%" | "100%" | "140%" | "200%") => {
    if (shouldLog(10)) {
      console.debug(`>>> [MENU ACTION] Set zoom to ${level}`);
    }
    setZoomLevel(level);
    const zoomPercent = parseInt(level);
    setZoomLevelStorage(zoomPercent);
  };

 const handleSetTitle = async (newTitle: string) => {
    if (shouldLog(10)) {
      console.debug(`>>> [MENU ACTION] Set title to ${newTitle}`);
    }
    if (shouldLog(9)) {
      log('[LADDER SWITCH]', `Click: "${getProjectName()}" -> "${newTitle}"`);
    }
    
    const currentTitle = getProjectName();
    const currentIsMiniGame = isMiniGameTitle(currentTitle);
    const newIsMiniGame = isMiniGameTitle(newTitle);
    log('[LADDER SWITCH]', `currentTitle=${currentTitle}, currentIsMiniGame=${currentIsMiniGame}, newIsMiniGame=${newIsMiniGame}, currentMiniGameFile=${dataService.getMiniGameFile()}`);
    
    if (onTitleSwitch) {
      const allowed = await onTitleSwitch(newTitle);
      if (!allowed) return;
    }
    
    // Confirm only when a new mini-game file will be created
    let willCreateNewFile = false;
    if (!currentIsMiniGame && newIsMiniGame) {
      const fileName = titleToFileName(newTitle);
      const existingFiles = await dataService.checkMiniGameFiles();
      if (!existingFiles.includes(fileName)) {
        willCreateNewFile = true;
      } else {
        // File exists — check if empty (will recreate)
        const prevMiniGameFile = dataService.getMiniGameFile();
        dataService.setMiniGameFile(fileName);
        try {
          const checkResult = await dataService.fetchMiniGamePlayers();
          if (checkResult.length === 0 && isAdmin) {
            willCreateNewFile = true;
          }
        } finally {
          // Restore previous mini-game file to avoid stale state
          dataService.setMiniGameFile(prevMiniGameFile);
        }
      }
    }
    if (willCreateNewFile) {
      if (!window.confirm(`Start a ${newTitle} tournament? This will copy all players and ratings to ${newTitle}.tab. Games entered will be saved to this mini-game file.`)) {
        return;
      }
    }
    
    setProjectName(newTitle);
    setProjectNameStorage(newTitle);
    
   if (newIsMiniGame) {
        // Switching to a mini-game (from ladder or from another mini-game):
        // create file if it doesn't exist or has 0 players, then switch data source
        lastRefreshHash.current = null;
        try {
          const fileName = titleToFileName(newTitle);
          const existingFiles = await dataService.checkMiniGameFiles();

          let miniGamePlayers: PlayerData[] = [];
          if (!existingFiles.includes(fileName)) {
            log('[MINI-GAME SWITCH]', `File ${fileName} not found, isAdmin=${isAdmin}`);
            if (!isAdmin) {
              log('[MINI-GAME SWITCH]', 'Not admin — cannot create new mini-game file');
              dataService.setMiniGameFile(null);
              return;
            }
            log('[MINI-GAME SWITCH]', `Calling copyPlayersToMiniGame(${fileName})`);
            await dataService.copyPlayersToMiniGame(fileName);
            log('[MINI-GAME SWITCH]', `copyPlayersToMiniGame completed for ${fileName}`);
            // Fetch the newly created mini-game data
            dataService.setMiniGameFile(fileName);
            miniGamePlayers = await dataService.fetchMiniGamePlayers();
          } else {
            // File exists — check if it has players. If empty, recreate it.
            dataService.setMiniGameFile(fileName);
            const checkResult = await dataService.fetchMiniGamePlayers();
            log('[MINI-GAME SWITCH]', `File ${fileName} exists, playerCount=${checkResult.length}`);
            if (checkResult.length === 0 && isAdmin) {
              log('[MINI-GAME SWITCH]', `File ${fileName} is empty — recreating with ladder players`);
              await dataService.copyPlayersToMiniGame(fileName);
              log('[MINI-GAME SWITCH]', `copyPlayersToMiniGame completed for ${fileName}`);
              miniGamePlayers = await dataService.fetchMiniGamePlayers();
            } else {
              log('[MINI-GAME SWITCH]', `File ${fileName} already exists with ${checkResult.length} players, using it`);
              miniGamePlayers = checkResult;
            }
          }

          dataService.setMiniGameFile(fileName);
          console.debug(`[LadderForm] Switched to mini-game ${fileName}`);

          // Directly set players from fetched mini-game data
          if (miniGamePlayers && miniGamePlayers.length > 0) {
            const playersWithResults = miniGamePlayers.map((player: PlayerData) => ({
              ...player,
              gameResults: player.gameResults || [...DEFAULT_GAME_RESULTS],
            }));
            setPlayers(playersWithResults);
            log('[MINI-GAME SWITCH]', `✓ Loaded ${playersWithResults.length} players from mini-game`);
            }
        } catch (error) {
          const fileName = titleToFileName(newTitle);
          log('[MINI-GAME SWITCH]', `Failed to switch to ${fileName}:`, error);
        }
     } else if (currentIsMiniGame && !newIsMiniGame) {
        // Switching away from mini-game: reset data source to ladder.tab
        log('[LADDER SWITCH]', `← Switching FROM mini-game (${dataService.getMiniGameFile()}) TO club ladder`);
        lastRefreshHash.current = null;
        dataService.setMiniGameFile(null);
        log('[LADDER SWITCH]', `Mini-game file cleared, calling refreshPlayers()`);
       // Reload players from ladder
       await refreshPlayers();
       log('[LADDER SWITCH]', `refreshPlayers() returned, players.length=${players.length}, currentMiniGameFile=${dataService.getMiniGameFile()}`);
     } else if (!newIsMiniGame && !currentIsMiniGame) {
   // Switching between regular ladder titles
        await refreshPlayers();
      }

    return;
  };

  const handleBulkPaste = () => {
    if (shouldLog(10)) {
      console.debug(">>> [MENU ACTION] Paste Multiple Results");
    }
    setShowBulkPasteDialog(true);
  };

  const handleApplyBulkResults = async (
    results: { cellOwnerRank: number; roundIndex: number; resultString: string }[],
  ) => {
    if (shouldLog(10)) {
      console.debug(`>>> [BULK PASTE] Applying ${results.length} entries`);
    }

    // Mark local changes if we're in server down mode
    if (isServerDownMode()) {
      markLocalChanges();
    }

  const updatedPlayers = players.map(p => {
      const playerResults = results.filter(r => r.cellOwnerRank === p.rank);
      if (playerResults.length === 0) return p;
      const src = p.gameResults || [...DEFAULT_GAME_RESULTS];
      const newGr = [...src];
      for (const r of playerResults) {
        newGr[r.roundIndex] = r.resultString;
      }
      return { ...p, gameResults: newGr };
    });

    setPlayers(updatedPlayers);
    await savePlayers(updatedPlayers);

    if (shouldLog(10)) {
      console.debug(`>>> [BULK PASTE] Successfully applied ${results.length} entries`);
    }
  };

  const showToast = (msg: string, duration: number = 2000) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), duration);
  };

  const scheduleGameCellSave = () => {
    if (debouncedGameSaveTimer.current) {
      clearTimeout(debouncedGameSaveTimer.current);
    }
    debouncedGameSaveTimer.current = setTimeout(() => {
      savePlayers(playersRef.current).catch((err: Error) => {
        console.error("Failed to save game cell:", err);
        showToast("Save failed — check console for details", 4000);
      });
    }, 300);
  };

  const INLINE_FIELD_ORDER = [
    "rank", "group", "lastName", "firstName", "rating", "nRating",
    "trophyEligible", "grade", "num_games", "attendance", "phone", "info", "school", "room"
  ];

  const normalizeTrophy = (text: string): boolean => {
    const trimmed = text.trim();
    if (trimmed.includes("-")) return false;
    return true;
  };

  const normalizePlayersTrophy = (players: PlayerData[]): PlayerData[] => {
    return players.map(p => ({ ...p, trophyEligible: p.trophyEligible !== false }));
  };

  const normalizePlayersAttendance = (players: PlayerData[]): PlayerData[] => {
    return players.map(p => ({ ...p, attendance: typeof p.attendance === 'number' ? p.attendance : (parseInt(String(p.attendance || '0')) || 0) }));
  };

  const createPlayerFromMapped = (mapped: Record<string, string | number>, currentPlayers: PlayerData[]): PlayerData => {
    const lastPlayer = currentPlayers[currentPlayers.length - 1];
    const newRank = findNextRank(currentPlayers);

    return {
      rank: newRank,
      group: String(mapped.group || '').trim() || lastPlayer?.group || "",
      lastName: String(mapped.lastName || '').trim(),
      firstName: String(mapped.firstName || '').trim(),
    rating: typeof mapped.rating === 'number' ? mapped.rating : (parseInt(String(mapped.rating || '0')) || 1),
     nRating: typeof mapped.nRating === 'number' ? mapped.nRating : (parseInt(String(mapped.nRating || '0')) || 0),
      trophyEligible: String((mapped as any).trophyEligible || '').trim() === "-"
        ? false
        : (lastPlayer?.trophyEligible !== false),
      grade: String(mapped.grade || '').trim() || lastPlayer?.grade || "",
      num_games: typeof mapped.num_games === 'number' ? mapped.num_games : (parseInt(String(mapped.num_games || '0')) || 0),
      attendance: typeof mapped.attendance === 'number' ? mapped.attendance : (parseInt(String(mapped.attendance || '0')) || 0),
      phone: String(mapped.phone || '').trim() || lastPlayer?.phone || "",
      info: String(mapped.info || '').trim() || lastPlayer?.info || "",
      school: String(mapped.school || '').trim() || lastPlayer?.school || "",
      room: String(mapped.room || '').trim() || lastPlayer?.room || "",
      gameResults: ((mapped as any).gameResults as (string | null)[]) || [...DEFAULT_GAME_RESULTS],
    };
  };

  const handleInlinePaste = (pastedText: string, startColIndex: number, currentPlayers: PlayerData[]) => {
    const rows = pastedText.split('\n').filter(r => r.trim());
    
    if (rows.length <= 1) {
      return { createdPlayers: [] as PlayerData[], remainingCols: null as string[] | null };
    }
    
    const createdPlayers: PlayerData[] = [];
    let remainingCols: string[] | null = null;
    let accumulatedPlayers = [...currentPlayers];

    for (let i = 0; i < rows.length; i++) {
      const cols = rows[i].split('\t');
      const mapped: Record<string, string | number> = {};
      const gameResults: (string | null)[] = [];

      for (let j = 0; j < cols.length; j++) {
        const fieldIndex = startColIndex + j;
        if (fieldIndex < INLINE_FIELD_ORDER.length) {
          const field = INLINE_FIELD_ORDER[fieldIndex];
          if (field === "rank") continue;
          mapped[field] = cols[j].trim();
        } else {
          gameResults[fieldIndex - INLINE_FIELD_ORDER.length] = cols[j].trim() || null;
        }
      }

      ['rating', 'nRating', 'num_games', 'attendance'].forEach(f => {
        if (mapped[f]) {
          mapped[f] = parseInt(String(mapped[f])) || 0;
        }
      });

      (mapped as any).gameResults = gameResults.length ? gameResults : [...DEFAULT_GAME_RESULTS];

      const hasNames = String(mapped.lastName || '').trim() && String(mapped.firstName || '').trim();

      if (hasNames) {
        const newPlayer = createPlayerFromMapped(mapped, accumulatedPlayers);
        createdPlayers.push(newPlayer);
        accumulatedPlayers.push(newPlayer);
      } else if (i === rows.length - 1) {
        remainingCols = cols;
      }
    }

    return { createdPlayers, remainingCols };
  };

  const moveFocusDown = (currentCell: HTMLElement) => {
    const cellId = currentCell.getAttribute('data-cell');
    if (!cellId) return;
    const playerRank = parseInt(cellId.match(/player-(\d+)/)?.[1] || '0');
    const isGameCell = cellId.includes('-game-');
    
    if (isGameCell) {
      const gameRound = parseInt(cellId.match(/game-(\d+)/)?.[1] || '0');
      const nextPlayerRank = playerRank + 1;
      if (nextPlayerRank > players.length) return;
      const targetCell = document.querySelector(`[data-cell="player-${nextPlayerRank}-game-${gameRound}"]`) as HTMLElement;
      if (targetCell) targetCell.focus();
      return;
    }
    
    const lastNum = parseInt(cellId.match(/-(\d+)$/)?.[1] || '0');
    const nextPlayerRank = playerRank + 1;
    if (nextPlayerRank > players.length) return;
    
    if (lastNum === 3) {
      const targetCell = document.querySelector(`[data-cell="player-${nextPlayerRank}-2"]`) as HTMLElement;
      if (targetCell) targetCell.focus();
    } else {
      const targetCell = document.querySelector(`[data-cell="player-${nextPlayerRank}-${lastNum}"]`) as HTMLElement;
      if (targetCell) targetCell.focus();
    }
  };

  const moveFocus = (currentCell: HTMLElement, direction: 'next' | 'prev') => {
    const cellId = currentCell.getAttribute('data-cell');
    if (!cellId) return;
    const playerRank = parseInt(cellId.match(/player-(\d+)/)?.[1] || '0');
    const isGameCell = cellId.includes('-game-');
    const gameRound = parseInt(cellId.match(/game-(\d+)/)?.[1] || '0');
    let nextPlayerRank = playerRank;
    let nextCol = 0;
    let nextGameRound = gameRound;
    if (isGameCell) {
      nextGameRound = direction === 'next' ? gameRound + 1 : gameRound - 1;
      if (nextGameRound >= 31) {
        nextGameRound = 0;
        nextPlayerRank = direction === 'next' ? playerRank + 1 : playerRank - 1;
      }
      if (nextGameRound < 0) {
        nextGameRound = 30;
        nextPlayerRank = direction === 'next' ? playerRank + 1 : playerRank - 1;
      }
      if (nextPlayerRank < 1 || nextPlayerRank > players.length) return;
      const targetCell = document.querySelector(`[data-cell="player-${nextPlayerRank}-game-${nextGameRound}"]`) as HTMLElement;
      if (targetCell) targetCell.focus();
      return;
    }
    const lastNum = parseInt(cellId.match(/-(\d+)$/)?.[1] || '0');
    nextCol = direction === 'next' ? lastNum + 1 : lastNum - 1;
    if (nextCol >= INLINE_FIELD_ORDER.length) {
      nextPlayerRank = direction === 'next' ? playerRank + 1 : playerRank - 1;
      nextCol = 0;
    }
    if (nextCol < 0) {
      nextPlayerRank = direction === 'next' ? playerRank + 1 : playerRank - 1;
      nextCol = INLINE_FIELD_ORDER.length - 1;
    }
    if (nextPlayerRank < 1 || nextPlayerRank > players.length) return;
    const field = INLINE_FIELD_ORDER[nextCol];
    const trophyColIndex = field === 'trophyEligible' ? 6 : nextCol;
    const targetCell = document.querySelector(`[data-cell="player-${nextPlayerRank}-${trophyColIndex}"]`) as HTMLElement;
    if (targetCell) targetCell.focus();
  };

  const handleMainTablePaste = (e: any, playerRank: number, startCol: number) => {
    const text = e.clipboardData?.getData('text') || '';
    const rows = text.split('\n').filter((r: string) => r.trim());
    if (rows.length <= 1) return;
    e.preventDefault();
    // Collect per-player updates immutably
    const updates: Map<number, Record<string, string | number>> = new Map();
    let col = startCol;
    for (let r = 0; r < rows.length; r++) {
      const cols = rows[r].split('\t');
      const targetRank = playerRank + r;
      if (!players.find(p => p.rank === targetRank)) continue;
      if (!updates.has(targetRank)) updates.set(targetRank, {});
      for (let c = 0; c < cols.length; c++) {
        const fieldIndex = col + c;
        if (fieldIndex >= INLINE_FIELD_ORDER.length) break;
        const field = INLINE_FIELD_ORDER[fieldIndex];
        if (field === 'rank' || field === 'trophyEligible') continue;
        const value = cols[c].trim();
        if (!value) continue;
        const parsed = field === 'rating' || field === 'nRating' || field === 'num_games' || field === 'attendance'
          ? parseInt(value) || 0
          : value;
        updates.get(targetRank)![field] = parsed;
      }
      col = startCol;
    }
    const updated = players.map(p => {
      const u = updates.get(p.rank);
      return u ? { ...p, ...u } : p;
    });
    setPlayers(updated);
    playersRef.current = updated;
    savePlayers(updated).catch((err: Error) => {
      console.error("Failed to save pasted data:", err);
      showToast("Save failed — pasted data may not persist", 4000);
    });
  };

  const handleGameCellPaste = (e: any, playerRank: number, startRound: number) => {
    const text = e.clipboardData?.getData('text') || '';
    const rows = text.split('\n').filter((r: string) => r.trim());
    if (rows.length <= 1) return;
    e.preventDefault();
    const newResults = [...(players.find(p => p.rank === playerRank)?.gameResults || [...DEFAULT_GAME_RESULTS])];
    for (let i = 0; i < rows.length && (startRound + i) < 31; i++) {
      newResults[startRound + i] = rows[i].trim() || null;
    }
    const updated = players.map(p =>
      p.rank === playerRank ? { ...p, gameResults: newResults } : p
    );
    setPlayers(updated);
    playersRef.current = updated;
    savePlayers(updated).catch((err: Error) => {
      console.error("Failed to save pasted game results:", err);
      showToast("Save failed — pasted results may not persist", 4000);
    });
  };

  const handleDeleteHiddenPlayers = () => {
    if (shouldLog(10)) {
      console.debug(">>> [MENU ACTION] Delete Hidden Players");
    }
    const hiddenPlayers = players.filter(p => {
      const hasResults = (p.gameResults || []).some(isValidGameResult);
      return p.group?.toLowerCase().endsWith('x') && !hasResults;
    });
    if (hiddenPlayers.length > 0) {
      setHiddenPlayersToDelete(hiddenPlayers);
      setDeleteAllPlayers(false);
    } else {
      setHiddenPlayersToDelete(players);
      setDeleteAllPlayers(true);
    }
    setCurrentDeleteIndex(0);
    setShowDeleteHiddenDialog(true);
  };

const handleDeleteConfirm = () => {
    const toDelete = hiddenPlayersToDeleteRef.current;
    const idx = currentDeleteIndexRef.current;
    const current = toDelete[idx];
    if (!current) return;
    const remainingPlayers = playersRef.current.filter(p => p.rank !== current.rank);
    setPlayers(remainingPlayers);
    savePlayers(remainingPlayers, true).catch((err) => {
      console.error("Failed to save after deleting player:", err);
      showToast("Save failed — player delete may not persist", 4000);
    });

    // Propagate delete to all mini-game files
    dataService.propagatePlayerDelete(current).catch((err) => {
      console.error("Failed to propagate player delete:", err);
      showToast("Failed to propagate delete to mini-games", 4000);
    });

    setCurrentDeleteIndex(prev => {
      if (prev >= toDelete.length - 1) {
        setShowDeleteHiddenDialog(false);
        setHiddenPlayersToDelete([]);
        setDeleteAllPlayers(false);
        return 0;
      }
      return prev + 1;
    });
  };

  const handleDeleteSkip = () => {
    const toDelete = hiddenPlayersToDeleteRef.current;
    setCurrentDeleteIndex(prev => {
      if (prev >= toDelete.length - 1) {
        setShowDeleteHiddenDialog(false);
        setHiddenPlayersToDelete([]);
        setDeleteAllPlayers(false);
        return 0;
      }
      return prev + 1;
    });
  };

  const handleDeleteCancel = () => {
    setShowDeleteHiddenDialog(false);
    setHiddenPlayersToDelete([]);
    setCurrentDeleteIndex(0);
    setDeleteAllPlayers(false);
  };

  const handleAutoLetter = () => {
    if (shouldLog(10)) {
      console.debug(">>> [MENU ACTION] Auto-Letter");
    }
    const updatedPlayers = players.map(p => {
      const effectiveRating = (p.nRating && p.nRating !== 0) ? p.nRating : p.rating;
      const isHidden = p.group?.toLowerCase().endsWith('x');
      let letter = "D";
      if (effectiveRating >= 1200) letter = "A1";
      else if (effectiveRating >= 1000) letter = "A";
      else if (effectiveRating >= 800) letter = "B";
      else if (effectiveRating >= 600) letter = "C";
      const newGroup = isHidden ? letter + "x" : letter;
      return { ...p, group: newGroup };
    });
    setPlayers(updatedPlayers);
    savePlayers(updatedPlayers, true).catch((err) => {
      console.error("Failed to save auto-letter:", err);
      showToast("Save failed — auto-letter may not persist", 4000);
    });
    showToast(`Auto-lettered ${players.length} players`);
  };

  const handleOpenPrintLabels = () => {
    setPrintLabelsDefault({ labelsPerPage: 20 });
    setPrintLabelsConfig(null);
    setShowPrintLabelsDialog(true);
  };

  const handlePrintLabels = (config: PrintLabelsConfig) => {
    setPrintLabelsConfig(config);
    setTimeout(() => window.print(), 100);
  };

  const handleClearPrintLabels = () => {
    setPrintLabelsConfig(null);
  };

  const scheduleDebouncedSaveAndPropagate = (rank: number, originalLastName: string, originalFirstName: string, updates: Record<string, unknown>) => {
    if (debouncedSaveTimer.current) {
      clearTimeout(debouncedSaveTimer.current);
    }
    pendingPlayerUpdate.current = { rank, originalLastName, originalFirstName, updates };
    debouncedSaveTimer.current = setTimeout(() => {
      const update = pendingPlayerUpdate.current;
      if (!update) return;
      pendingPlayerUpdate.current = null;
      savePlayers(playersRef.current, true).then(() => {
        dataService.propagatePlayerUpdate(update.rank, update.originalLastName, update.originalFirstName, update.updates).catch((err) => {
          console.error("Failed to propagate player update:", err);
          showToast("Failed to propagate player update to mini-games", 4000);
        });
      }).catch((err) => {
        console.error("Failed to save player update:", err);
        showToast("Save failed — player update may not persist", 4000);
      });
    }, 1000);
  };

  const handleAddPlayer = () => {
    if (shouldLog(10)) {
      console.debug(">>> [MENU ACTION] Add Player");
    }
    setAddPlayerSuggestedRank(undefined);
    setIsAddPlayerDialogOpen(true);
  };

 const findNextRank = (cands: PlayerData[], sug?: number, label?: string) => {
     const maxRank = cands.reduce((max, p) => Math.max(max, p.rank || 0), 0);
     const result = sug !== undefined ? sug : maxRank + 1;
     console.debug(`[DEBUG findNextRank] ${label || ''} cands.length=${cands.length} maxRank=${maxRank} sug=${sug} => result=${result}`);
     return result;
   };

  const handleAddPlayerSubmit = (
       playerData: Omit<PlayerData, "rank" | "nRating" | "gameResults">,
       suggestedRank?: number,
     ) => {
       console.debug(`>>> [ACTION] handleAddPlayerSubmit - Rank: ${suggestedRank}, Name: ${playerData.firstName} ${playerData.lastName}`);
      // Mark local changes if we're in server down mode
      if (isServerDownMode()) {
        markLocalChanges();
      }

     setPlayers((prevPlayers) => {
        const newRank = findNextRank(prevPlayers, suggestedRank);

       const newPlayer: PlayerData = {
         ...playerData,
         rank: newRank,
         nRating: Math.abs(playerData.rating || 1),
         trophyEligible: true,
         gameResults: [...DEFAULT_GAME_RESULTS],
       };

       const updatedPlayers = [...prevPlayers, newPlayer];
       updatedPlayers.sort((a, b) => a.rank - b.rank);

      savePlayers(updatedPlayers).catch((err) => {
        console.error("Failed to save added player:", err);
        showToast("Save failed — added player may not persist", 4000);
      });

      // Propagate player to all mini-game files or club ladder
      dataService.propagatePlayerAdd(newPlayer).catch((err) => {
        console.error("Failed to propagate player:", err);
        showToast("Failed to propagate player to mini-games", 4000);
      });

      return updatedPlayers;
    });

    // Also update pendingPlayers so the error correction flow includes the new player
    if (pendingPlayers) {
      const newRank = findNextRank(pendingPlayers, suggestedRank);

      const newPlayer: PlayerData = {
        ...playerData,
        rank: newRank,
        nRating: Math.abs(playerData.rating || 1),
        trophyEligible: true,
        gameResults: [...DEFAULT_GAME_RESULTS],
      };

      const updatedPending = [...pendingPlayers, newPlayer];
      updatedPending.sort((a, b) => a.rank - b.rank);
      setPendingPlayers(updatedPending);
      latestPendingPlayersRef.current = updatedPending;
    }

    if (shouldLog(10)) {
      console.debug(`New player added successfully`);
    }
  };

  const checkServerVersion = async (): Promise<boolean> => {
    const serverUrl = getServerUrl();
    if (!serverUrl) return true;
    
    try {
      // Key header unlocks full write-health detail (lastError is hidden from
      // anonymous /health callers)
      const data = await fetchHealth(serverUrl, loadUserSettings().apiKey, 3000);
      
      if (!data) return true;
      
      const clientVersion = import.meta.env.PACKAGE_VERSION;
      setServerVersion(data.version || '');
      
      // Check write health
      if (data.writeHealth && data.writeHealth.consecutiveFailures > 0) {
        const wh = data.writeHealth;
        setWriteErrors({
          count: wh.consecutiveFailures,
          message: wh.lastError || 'Write failed',
        });
      }
      
      return data.version === clientVersion;
    } catch {
      return true; // Server unreachable, allow proceeding
    }
  };

  const handleToggleAdmin = async () => {
    if (shouldLog(10)) {
      console.debug(">>> [MENU ACTION] Toggle admin mode");
    }
    
    const myClientId = getClientId();
    
    if (!isAdmin) {
      // Attempting to enter admin mode
      
      // Local mode: no server configured, always allow immediately
      const serverUrl = getServerUrl();
      if (!serverUrl) {
        console.debug('[ADMIN_LOCK] Local mode - entering admin mode directly');
        setIsAdmin(true);
        return;
      }
      
      // Check server version
      const versionsMatch = await checkServerVersion();
      if (!versionsMatch) {
        setShowVersionWarningDialog(true);
        return;
      }
      
      // Server mode: check lock status
      const lockInfo = await getAdminLockInfo();
      
      // Check if server is blocking admin access (no API key configured)
      if (lockInfo.adminBlocked) {
        alert("Admin mode is not available:\n\nThe server does not have an admin API key configured. Contact your server administrator to set ADMIN_API_KEY in the server environment.");
        return;
      }
      
      // Check if server is unreachable first
      if (lockInfo.serverReachable === false) {
        alert("Cannot reach admin server. Please check:\n\n- Server URL is correct\n- Server is running\n- Network connection is active\n\nServer: " + (serverUrl || 'unknown'));
        return;
      }
      
      if (lockInfo.locked && lockInfo.holderId !== myClientId) {
        // Show override dialog instead of alert
        setOverrideLockHolder(lockInfo.holderName || "Another user");
        setOverrideTimeout(Math.ceil((lockInfo.expiresAt! - Date.now()) / 1000));
        setShowOverrideDialog(true);
        return;
      }
      
      // Try to acquire lock normally first
      const acquired = await tryAcquireAdminLock();
      if (acquired) {
        setIsAdmin(true);
      } else {
        // Acquisition failed - check what's happening and offer force acquire
        const lockInfo2 = await getAdminLockInfo();
        
        if (lockInfo2.adminBlocked) {
          alert("Admin mode is not available:\n\nThe server does not have an admin API key configured. Contact your server administrator to set ADMIN_API_KEY in the server environment.");
          return;
        }
        
        if (lockInfo2.serverReachable === false) {
          alert("Cannot reach admin server. Please check:\n\n- Server URL is correct\n- Server is running\n- Network connection is active");
          return;
        }
        
        if (lockInfo2.locked && lockInfo2.holderId !== myClientId) {
          // Another user holds it - show override dialog
          setOverrideLockHolder(lockInfo2.holderName || "Another user");
          const expiresAt = lockInfo2.expiresAt;
          if (expiresAt && expiresAt > Date.now()) {
            setOverrideTimeout(Math.ceil((expiresAt - Date.now()) / 1000));
          } else {
            setOverrideTimeout(0); // Lock expired or no expiry info
          }
          setShowOverrideDialog(true);
        } else if (lockInfo2.locked && lockInfo2.holderId === myClientId) {
          // We hold the lock but acquire failed - force it
          const forced = await forceAcquireAdminLock();
          if (forced) {
            setIsAdmin(true);
          } else {
            alert("Failed to reacquire admin lock. Try refreshing the page.");
          }
        } else {
          // No lock held - try force acquire as last resort
          const forced = await forceAcquireAdminLock();
          if (forced) {
            setIsAdmin(true);
          } else {
            alert("Failed to acquire admin lock. Check the browser console for details.");
          }
        }
      }
    } else {
      // Exiting admin mode - release lock
      releaseAdminLock().catch(err => console.error('[ADMIN_LOCK] Failed to release lock:', err));
      setIsAdmin(false);
      clearAdminMode();
      // Refresh available mini-games so newly created ones appear for non-admin users
      fetchAvailableMiniGames();
    }
  };

  // Expose admin toggle handler to parent
  useEffect(() => {
    onSetToggleAdmin?.(handleToggleAdmin);
  }, [onSetToggleAdmin, handleToggleAdmin]);

  // Check if any mini-game has results (localStorage for LOCAL, server API for SERVER)
  useEffect(() => {
    let cancelled = false;
    const check = async () => {
      if (dataService.getMode() === DataServiceMode.LOCAL) {
        return miniGamesHaveResults();
      } else {
        const files = await dataService.checkMiniGameFiles();
        return files.length > 0;
      }
    };
    check().then(result => {
      if (!cancelled) setMiniGamesHaveResultsFlag(result);
    });
    return () => { cancelled = true; };
  }, [players]);

  // Report mini-game status to App when it changes
  useEffect(() => {
    onTournamentActiveChange?.(miniGamesHaveResultsFlag);
  }, [miniGamesHaveResultsFlag, onTournamentActiveChange]);

  // Keyboard shortcuts: Ctrl+1 through Ctrl+9 to switch ladders (skips current)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Don't trigger if user is typing in an input
      const tag = (e.target as HTMLElement).tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (!e.ctrlKey) return;

      const num = parseInt(e.key);
      if (isNaN(num) || num < 1 || num > 9) return;

      e.preventDefault();
      const targetTitle = SHORTCUT_TO_TITLE[num];
      if (targetTitle) {
        const targetIsMiniGame = isMiniGameTitle(targetTitle);
        // Allow shortcut for Ladder (club ladder) unconditionally;
        // for mini-games, only allow if the file exists on server
        const targetFileName = titleToFileName(targetTitle);
        const isAvailable = !targetIsMiniGame || availableMiniGames.includes(targetFileName);
        if (isAvailable) {
          console.debug(`>>> [LADDER SWITCH] Ctrl+${num} -> ${targetTitle}`);
          handleSetTitle(targetTitle);
        } else {
          log('[LADDER SWITCH]', `Ctrl+${num} -> ${targetTitle} blocked: file not available`);
        }
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [availableMiniGames, handleSetTitle, clearCurrentCell]);

  const handleSplashEnterAdminMode = async () => {
    const serverUrl = splashServerUrl.trim();
    
    if (!serverUrl) {
      // Local mode - enter admin mode immediately
      setIsAdmin(true);
      return;
    }
    
    // Server mode - save settings and check version
    saveUserSettings({ server: serverUrl, apiKey: splashApiKey });
    if (splashApiKey.trim()) {
      saveLastWorkingConfig(serverUrl, splashApiKey);
    }
    
    // Check server version
    const versionsMatch = await checkServerVersion();
    if (!versionsMatch) {
      setShowVersionWarningDialog(true);
      return;
    }
    
    const acquired = await tryAcquireAdminLock();
    if (acquired) {
      setIsAdmin(true);
    } else {
                   const lockInfo = await getAdminLockInfo();
                    if (lockInfo.adminBlocked) {
                      alert("Admin mode is not available:\n\nThe server does not have an admin API key configured. Contact your server administrator to set ADMIN_API_KEY in the server environment.");
                      return;
                    }
                    if (lockInfo.serverReachable === false) {
                      alert("Cannot reach admin server. Please check your connection.");
                      return;
                    }
      
      if (lockInfo.locked && lockInfo.holderId !== getClientId()) {
        setOverrideLockHolder(lockInfo.holderName || "Another user");
        setOverrideTimeout(Math.ceil((lockInfo.expiresAt! - Date.now()) / 1000));
        setShowOverrideDialog(true);
      } else {
        alert('Failed to acquire admin lock. Please check your API key and try again.');
      }
    }
  };

  const handleSplashConnect = () => {
    const trimmedServer = splashServerUrl.trim();
    
    // Save settings to localStorage before reloading
    saveUserSettings({ server: trimmedServer, apiKey: splashApiKey });
    if (trimmedServer) {
      saveLastWorkingConfig(trimmedServer, splashApiKey);
    }
    
    console.debug('[Splash] Connecting to server:', trimmedServer || '(local mode)');
    window.location.reload();
  };

  const exportPlayers = () => {
    if (shouldLog(10)) {
      console.debug(`>>> [BUTTON PRESSED] Export - ${players.length} players`);
    }
    if (players.length === 0) {
      console.error("No players to export");
      return;
    }

    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    // Get everything before first space (handles underscores correctly)
    let titlePart = projectName.split(" ")[0];
    // Strip any existing timestamp suffix to avoid double timestamps
    titlePart = titlePart.replace(/_\d{4}-\d{2}-\d{2}(T\d{2}-\d{2}-\d{2}[^.]*)?$/, "");
    const filename = `${titlePart}_${timestamp}.tab`;

    const headerLine =
      `Group\tLast Name\tFirst Name\tRating\tRnk\tN Rate\tGr\tGms\tAttendance\tPhone\tInfo\tSchool\tRoom\t1\t2\t3\t4\t5\t6\t7\t8\t9\t10\t11\t12\t13\t14\t15\t16\t17\t18\t19\t20\t21\t22\t23\t24\t25\t26\t27\t28\t29\t30\t31\tVersion ${import.meta.env.PACKAGE_VERSION}`;

    let output = headerLine + "\n";

    players.forEach((player) => {
      const gameResults = player.gameResults || [...DEFAULT_GAME_RESULTS];

      output += `${player.group || ""}\t${player.lastName || ""}\t${player.firstName || ""}\t${formatRatingForExport(player.rating, player.trophyEligible)}\t${player.rank}\t${formatRatingForExport(player.nRating, player.trophyEligible)}\t${player.grade || ""}\t${player.num_games || 0}\t${player.attendance || ""}\t${player.phone || ""}\t${player.info || ""}\t${player.school || ""}\t${player.room || ""}`;

      output += "\t" + gameResults.map((r) => r || "").join("\t");
      output += "\n";
    });

    const blob = new Blob([output], { type: "text/plain" });
    const url = URL.createObjectURL(blob);

    const a = document.createElement("a");
    a.href = url;
    a.download = filename;

    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);

    if (shouldLog(10)) {
      console.debug(`Exported ${players.length} players to ${filename}`);
    }
  };

  if ((!players || players.length === 0) && !pendingImport && !pendingRestore) {
    return (
      <div style={{ padding: "2rem", textAlign: "center", color: "#64748b" }}>
        <h1>{projectName}</h1>
        <p style={{ marginTop: "1rem", fontSize: "1.125rem" }}>
          'No players loaded.'
        </p>
        
        {/* Server Connection Section */}
        <div
          style={{
            marginTop: "2rem",
            marginBottom: "2rem",
            padding: "1.5rem",
            backgroundColor: "#f8fafc",
            borderRadius: "0.5rem",
            border: "1px solid #e2e8f0",
            maxWidth: "500px",
            marginLeft: "auto",
            marginRight: "auto",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: "0.5rem",
              marginBottom: "1rem",
              color: "#374151",
              fontSize: "0.875rem",
              fontWeight: "600",
            }}
          >
            <Server size={18} />
            <span>Connect to Server</span>
          </div>
          
          {/* Status messages */}
          {splashServerUrl && !hasLocalPlayerData && (
            <p
              style={{
                marginBottom: "0.5rem",
                fontSize: "0.875rem",
                color: "#64748b",
                fontStyle: "italic",
              }}
            >
              Auto-detected server: {splashServerUrl}. Click Connect to use it, or enter a different URL.
            </p>
          )}
          {retryErrorMessage && (
            <p
              style={{
                marginBottom: "1rem",
                fontSize: "0.875rem",
                color: "#dc2626",
                fontStyle: "italic",
              }}
            >
              {retryErrorMessage}
            </p>
          )}
          {!hasLocalPlayerData && !retryErrorMessage && (
            <p
              style={{
                marginBottom: "1rem",
                fontSize: "0.875rem",
                color: "#64748b",
                fontStyle: "italic",
              }}
            >
              No local player data found. Click Connect to load from server, or load a file.
            </p>
          )}
          
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.75rem", marginBottom: "1rem" }}>
            <input
              type="text"
              placeholder="Server URL (auto-detected)"
              value={splashServerUrl}
              onChange={(e) => {
                debugInput("Splash:Server URL", e.target.value);
                setSplashServerUrl(e.target.value);
              }}
              style={{
                padding: "0.5rem",
                border: "1px solid #d1d5db",
                borderRadius: "0.25rem",
                fontSize: "0.875rem",
              }}
            />
            <input
              type="password"
              placeholder="API Key (optional)"
              value={splashApiKey}
              onChange={(e) => {
                debugInput("Splash:API Key", e.target.value);
                setSplashApiKey(e.target.value);
              }}
              style={{
                padding: "0.5rem",
                border: "1px solid #d1d5db",
                borderRadius: "0.25rem",
                fontSize: "0.875rem",
              }}
            />
          </div>
          
          <div style={{ display: "flex", gap: "0.75rem", justifyContent: "center", flexWrap: "wrap" }}>
<button
               onClick={() => { debugClick("Splash:Connect"); handleSplashConnect(); }}
              style={{
                padding: "0.625rem 1.25rem",
                backgroundColor: "#3b82f6",
                color: "white",
                border: "none",
                borderRadius: "0.25rem",
                fontSize: "0.875rem",
                cursor: "pointer",
                fontWeight: "500",
              }}
            >
              Connect
            </button>
<button
               onClick={() => { debugClick("Splash:Settings"); setShowSettings?.(true); }}
              style={{
                padding: "0.625rem 1.25rem",
                backgroundColor: "white",
                color: "#374151",
                border: "1px solid #d1d5db",
                borderRadius: "0.25rem",
                fontSize: "0.875rem",
                cursor: "pointer",
                fontWeight: "500",
              }}
            >
              Settings
            </button>
          </div>
          
          <p
            style={{
              marginTop: "0.75rem",
              fontSize: "0.75rem",
              color: "#64748b",
            }}
          >
            Server URL is auto-detected from your location. Clear the field for local mode (no server). Changes are auto-saved.
          </p>
        </div>
        
        {/* Local Options */}
        <div>
<button
             onClick={() => { debugClick("Splash:Load File"); fileInputRef.current?.click(); }}
            style={{
              padding: "0.75rem 1.5rem",
              backgroundColor: "#3b82f6",
              color: "white",
              border: "none",
              borderRadius: "0.375rem",
              fontSize: "1rem",
              cursor: "pointer",
              marginRight: "1rem",
            }}
          >
            Load File
          </button>
<button
             onClick={() => {
               debugClick("Splash:Load Sample Data");
               const samplePlayers = loadSampleData();
               setPlayers(samplePlayers);
               setSortBy(null);
             }}
            style={{
              padding: "0.75rem 1.5rem",
              backgroundColor: "#10b981",
              color: "white",
              border: "none",
              borderRadius: "0.375rem",
              fontSize: "1rem",
              cursor: "pointer",
            }}
          >
            Load Sample Data
          </button>
          {!isAdmin && (
<button
               onClick={() => { debugClick("Splash:Enter Admin Mode"); handleSplashEnterAdminMode(); }}
              style={{
                padding: "0.75rem 1.5rem",
                backgroundColor: "#8b5cf6",
                color: "white",
                border: "none",
                borderRadius: "0.375rem",
                fontSize: "1rem",
                cursor: "pointer",
              }}
            >
              Enter Admin Mode
            </button>
          )}
        </div>
        
        {/* Drop Zone for .tab and .zip files */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          onDragLeave={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          onDrop={(e) => {
            e.preventDefault();
            e.stopPropagation();
            const files = e.dataTransfer.files;
            if (files.length > 0) {
              const file = files[0];
              const ext = file.name.split('.').pop()?.toLowerCase();
              if (ext === 'tab' || ext === 'txt' || ext === 'xls') {
                setLastFile(file);
                loadPlayers(file);
              } else if (ext === 'zip') {
                loadZipFile(file);
              } else {
                alert('Please drop a .tab, .xls, .txt, or .zip file');
              }
            }
          }}
          style={{
            marginTop: "1.5rem",
            padding: "2rem",
            border: "2px dashed #cbd5e1",
            borderRadius: "0.5rem",
            backgroundColor: "#f8fafc",
            textAlign: "center",
            color: "#64748b",
            fontSize: "0.875rem",
            transition: "border-color 0.2s, background-color 0.2s",
          }}
        >
          <div style={{ marginBottom: "0.5rem", fontSize: "1.5rem" }}>📄</div>
          <p style={{ margin: 0, fontWeight: "500", color: "#374151" }}>Drop .tab, .xls, .txt, or .zip file here</p>
          <p style={{ margin: "0.25rem 0 0 0", fontSize: "0.75rem" }}>or use the Load File button above</p>
        </div>

        {/* Hidden file input for splash screen */}
        <input
          type="file"
          ref={fileInputRef}
          accept=".txt,.tab,.xls,.zip"
          style={{ display: "none" }}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) {
              const ext = file.name.split('.').pop()?.toLowerCase();
              if (ext === 'zip') {
                loadZipFile(file);
              } else {
                setLastFile(file);
                loadPlayers(file);
              }
            }
          }}
        />
      </div>
    );
  }

  // Retry server connection
  const handleRetryConnection = async () => {
    setIsRetryingConnection(true);
    setRetryErrorMessage(null);
    
    try {
      const isReachable = await testServerConnection();
      
      if (isReachable) {
        console.debug('[ServerDownDialog] Server is now reachable!');
        onDismissServerDown?.();
        // Reload to reconnect properly
        setTimeout(() => window.location.reload(), 500);
      } else {
        setRetryErrorMessage('Server is still unreachable. Please try again later.');
        setIsRetryingConnection(false);
      }
    } catch (error) {
      setRetryErrorMessage('Failed to connect to server. Please try again later.');
      setIsRetryingConnection(false);
    }
  };

  const isHiddenPlayer = (p: PlayerData) => hideHiddenPlayers && p.group?.toLowerCase().endsWith('x') && !(p.gameResults || []).some(isValidGameResult);
  const visiblePlayers = players.filter(p => !isHiddenPlayer(p));
  const effectiveShowRoundRobin = showRoundRobin && visiblePlayers.length <= 31;

  // Server-down blocking dialog - shown at startup when server is unreachable
  if (showServerDownBlocking) {
    const userSettings = loadUserSettings();
    let configuredServerUrl = userSettings.server?.trim() || '';

    return (
      <>
        {/* Admin lock override dialog - rendered first to appear on top */}
        {showOverrideDialog && (
          <div
            style={{
              position: "fixed",
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              backgroundColor: "rgba(0, 0, 0, 0.5)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              zIndex: 10001,
            }}
          >
            <div
              style={{
                backgroundColor: "white",
                borderRadius: "0.75rem",
                padding: "2rem",
                maxWidth: "450px",
                width: "90%",
                boxShadow: "0 20px 25px -5px rgba(0, 0, 0, 0.1)",
              }}
            >
              <div style={{ fontSize: "1.25rem", fontWeight: 600, marginBottom: "1.5rem", display: "flex", alignItems: "center", gap: "0.5rem" }}>
                <span>🔄</span> Admin Mode Lock Held
              </div>
              
              <div style={{ marginBottom: "1rem" }}>
                <div style={{ color: "#64748b", fontSize: "0.875rem", marginBottom: "0.25rem" }}>
                  Admin mode is currently held by:
                </div>
                <div style={{ fontSize: "1.125rem", fontWeight: 500, color: "#1e293b" }}>
                  "{overrideLockHolder}"
                </div>
              </div>
              
              <div style={{ marginBottom: "1.5rem", padding: "0.75rem", backgroundColor: "#f8fafc", borderRadius: "0.5rem" }}>
                <div style={{ fontSize: "0.875rem", color: "#64748b" }}>
                  Available in: <strong style={{ color: "#1e293b", fontSize: "1.125rem" }}>{overrideTimeout}</strong> seconds
                </div>
              </div>
              
              <div style={{ display: "flex", gap: "0.75rem", marginBottom: "1rem" }}>
                <button
                  onClick={async () => {
                    debugClick("Override:Wait");
                    setShowOverrideDialog(false);
                    const acquired = await tryAcquireAdminLock();
                    if (acquired) {
                      setIsAdmin(true);
                    }
                  }}
                  disabled={overrideTimeout > 0}
                  style={{
                    flex: 1,
                    padding: "0.75rem 1rem",
                    backgroundColor: overrideTimeout > 0 ? "#cbd5e1" : "#3b82f6",
                    color: "white",
                    border: "none",
                    borderRadius: "0.5rem",
                    fontWeight: 600,
                    cursor: overrideTimeout > 0 ? "not-allowed" : "pointer",
                    fontSize: "1rem",
                  }}
                >
                  Wait ({overrideTimeout}s)
                </button>

                <button
                  onClick={async () => {
                    debugClick("Override:Force");
                    setShowOverrideDialog(false);
                    const acquired = await forceAcquireAdminLock();
                    if (acquired) {
                      setIsAdmin(true);
                    }
                  }}
                  style={{
                    flex: 1,
                    padding: "0.75rem 1rem",
                    backgroundColor: "#ef4444",
                    color: "white",
                    border: "none",
                    borderRadius: "0.5rem",
                    fontWeight: 600,
                    cursor: "pointer",
                    fontSize: "1rem",
                  }}
                >
                  Override Lock
                </button>
              </div>

              <button
                onClick={() => {
                  debugClick("Override:Cancel");
                  setShowOverrideDialog(false);
                }}
                style={{
                  width: "100%",
                  padding: "0.625rem 1rem",
                  backgroundColor: "white",
                  color: "#64748b",
                  border: "1px solid #d1d5db",
                  borderRadius: "0.5rem",
                  fontWeight: 500,
                  cursor: "pointer",
                  fontSize: "0.875rem",
                }}
              >
                Cancel
              </button>
              
              <div style={{ color: "#f59e0b", fontSize: "0.875rem", display: "flex", alignItems: "center", gap: "0.5rem" }}>
                <span>⚠️</span> Dangerous: allows multiple admins simultaneously!
              </div>
            </div>
          </div>
         )}

        <div
          style={{
            position: "fixed",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: "rgba(0, 0, 0, 0.7)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 10000,
          }}
        >
          <div
            style={{
              backgroundColor: "white",
              borderRadius: "0.75rem",
              padding: "2rem",
              maxWidth: "500px",
              width: "90%",
              boxShadow: "0 20px 25px -5px rgba(0, 0, 0, 0.1), 0 10px 10px -5px rgba(0, 0, 0, 0.04)",
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: "0.75rem",
                marginBottom: "1.5rem",
              }}
            >
              <Server size={32} color="#f59e0b" />
              <h2
                style={{
                  fontSize: "1.5rem",
                  fontWeight: "700",
                  color: "#1f2937",
                  margin: 0,
                }}
              >
                Server Unavailable
              </h2>
            </div>

            <div
              style={{
                marginBottom: "1.5rem",
                padding: "1rem",
                backgroundColor: "#fffbeb",
                borderLeft: "4px solid #f59e0b",
                borderRadius: "0.25rem",
              }}
            >
              <p style={{ fontSize: "0.95rem", color: "#92400e", margin: 0, lineHeight: "1.5" }}>
                The configured server is currently unreachable.
              </p>
              {configuredServerUrl && (
                <p style={{ fontSize: "0.875rem", color: "#78350f", marginTop: "0.5rem", margin: 0 }}>
                  <strong>Server:</strong> {configuredServerUrl}
                </p>
              )}
            </div>

            <p style={{ fontSize: "0.9rem", color: "#374151", marginBottom: "1.5rem", lineHeight: "1.5" }}>
              You can continue working in local mode. Changes will be saved locally and synced when the server becomes available again.
            </p>

            {/* Retry error message */}
            {retryErrorMessage && (
              <div
                style={{
                  marginBottom: "1rem",
                  padding: "0.75rem",
                  backgroundColor: "#fee2e2",
                  borderLeft: "4px solid #ef4444",
                  borderRadius: "0.25rem",
                }}
              >
                <p style={{ fontSize: "0.875rem", color: "#b91c1c", margin: 0 }}>
                  {retryErrorMessage}
                </p>
              </div>
            )}

            <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
<button
                 onClick={() => {
                   debugClick("ServerDown:Local Mode");
                   console.debug('[ServerDownDialog] Proceeding in local mode');
                   if (splashServerUrl.trim()) {
                     saveLastWorkingConfig(splashServerUrl.trim(), splashApiKey);
                     saveUserSettings({ server: '', apiKey: '' });
                     console.debug('[ServerDownDialog] Saved last working config, clearing server URL for local mode');
                   }
                   onDismissServerDown?.();
                   setTimeout(() => window.location.reload(), 300);
                 }}
                style={{
                  padding: "0.875rem 1.5rem",
                  backgroundColor: "#f59e0b",
                  color: "white",
                  border: "none",
                  borderRadius: "0.375rem",
                  fontSize: "1rem",
                  cursor: "pointer",
                  fontWeight: "600",
                }}
              >
                Proceed in Local Mode
              </button>
              
<button
                 onClick={() => {
                   debugClick("ServerDown:Change Settings");
                   console.debug('[ServerDownDialog] Opening settings, hiding blocking dialog');
                   onDismissServerDown?.();
                   setShowSettings?.(true);
                 }}
                style={{
                  padding: "0.875rem 1.5rem",
                  backgroundColor: "white",
                  color: "#374151",
                  border: "1px solid #d1d5db",
                  borderRadius: "0.375rem",
                  fontSize: "1rem",
                  cursor: "pointer",
                  fontWeight: "600",
                }}
              >
                Change Server Settings
              </button>
              
<button
                 onClick={() => { debugClick("ServerDown:Retry"); handleRetryConnection(); }}
                 disabled={isRetryingConnection}
                style={{
                  padding: "0.875rem 1.5rem",
                  backgroundColor: isRetryingConnection ? "#9ca3af" : "#3b82f6",
                  color: "white",
                  border: "none",
                  borderRadius: "0.375rem",
                  fontSize: "1rem",
                  cursor: isRetryingConnection ? "not-allowed" : "pointer",
                  fontWeight: "600",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: "0.5rem",
                }}
              >
                {isRetryingConnection ? (
                  <>
                    <span style={{ animation: "spin 1s linear infinite" }}>⏳</span>
                    Retrying...
                  </>
                ) : (
                  'Retry Connection'
                )}
              </button>
            </div>
          </div>
        </div>
      </>
    );
  }

  const ladderColor = LADDER_COLORS[projectName || ""] || "#555555";
  const headerBg = ladderColor;
  const headerBorder = "rgba(255, 255, 255, 0.15)";

  return (
    <>
      {showVersionWarningDialog && (
        <div
          style={{
            position: "fixed",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: "rgba(0, 0, 0, 0.5)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 10002,
          }}
        >
          <div
            style={{
              backgroundColor: "white",
              borderRadius: "0.75rem",
              padding: "2rem",
              maxWidth: "450px",
              width: "90%",
              boxShadow: "0 20px 25px -5px rgba(0, 0, 0, 0.1)",
            }}
          >
            <div style={{ fontSize: "1.25rem", fontWeight: 600, marginBottom: "1.5rem", display: "flex", alignItems: "center", gap: "0.5rem" }}>
              <span>⚠️</span> Version Mismatch Detected
            </div>
              
            <div style={{ marginBottom: "1.5rem", padding: "1rem", backgroundColor: "#fef3c7", borderRadius: "0.5rem", border: "1px solid #fbbf24" }}>
              <div style={{ fontSize: "0.875rem", color: "#92400e", marginBottom: "0.5rem" }}>
                Client version and server version do not match.
              </div>
              <div style={{ fontSize: "0.875rem", color: "#92400e" }}>
                Client: <strong>{import.meta.env.PACKAGE_VERSION}</strong> &nbsp;|&nbsp; Server: <strong>{serverVersion}</strong>
              </div>
            </div>
              
            <div style={{ display: "flex", gap: "0.75rem" }}>
              <button
                onClick={() => { debugClick("VersionWarning:Cancel"); setShowVersionWarningDialog(false); }}
                style={{
                  flex: 1,
                  padding: "0.75rem 1rem",
                  backgroundColor: "#ef4444",
                  color: "white",
                  border: "none",
                  borderRadius: "0.5rem",
                  fontWeight: 600,
                  cursor: "pointer",
                  fontSize: "1rem",
                }}
              >
                Cancel
              </button>
              <button
                onClick={async () => {
                  debugClick("VersionWarning:Enter Admin Mode");
                  setShowVersionWarningDialog(false);
                  const serverUrl = getServerUrl();
                  if (!serverUrl) {
                    setIsAdmin(true);
                    return;
                  }
                  const lockInfo = await getAdminLockInfo();
                  if (lockInfo.adminBlocked) {
                    alert("Admin mode is not available:\n\nThe server does not have an admin API key configured. Contact your server administrator to set ADMIN_API_KEY in the server environment.");
                    return;
                  }
                  if (lockInfo.serverReachable === false) {
                    alert("Cannot reach admin server. Please check:\n\n- Server URL is correct\n- Server is running\n- Network connection is active\n\nServer: " + serverUrl);
                    return;
                  }
                  if (lockInfo.locked && lockInfo.holderId !== getClientId()) {
                    setOverrideLockHolder(lockInfo.holderName || "Another user");
                    setOverrideTimeout(Math.ceil((lockInfo.expiresAt! - Date.now()) / 1000));
                    setShowOverrideDialog(true);
                    return;
                  }
                  const acquired = await tryAcquireAdminLock();
                  if (acquired) {
                    setIsAdmin(true);
                  } else {
                    const lockInfo2 = await getAdminLockInfo();
                    if (lockInfo2.serverReachable === false) {
                      alert("Cannot reach admin server. Please check your connection.");
                      return;
                    }
                    if (lockInfo2.locked && lockInfo2.holderId !== getClientId()) {
                      setOverrideLockHolder(lockInfo2.holderName || "Another user");
                      const expiresAt = lockInfo2.expiresAt;
                      if (expiresAt && expiresAt > Date.now()) {
                        setOverrideTimeout(Math.ceil((expiresAt - Date.now()) / 1000));
                      } else {
                        setOverrideTimeout(0);
                      }
                      setShowOverrideDialog(true);
                    } else if (lockInfo2.locked && lockInfo2.holderId === getClientId()) {
                      const forced = await forceAcquireAdminLock();
                      if (forced) {
                        setIsAdmin(true);
                      } else {
                        alert("Failed to reacquire admin lock. Try refreshing the page.");
                      }
                    } else {
                      const forced = await forceAcquireAdminLock();
                      if (forced) {
                        setIsAdmin(true);
                      } else {
                        alert("Failed to acquire admin lock. Check the browser console for details.");
                      }
                    }
                  }
                }}
                style={{
                  flex: 1,
                  padding: "0.75rem 1rem",
                  backgroundColor: "#f59e0b",
                  color: "white",
                  border: "none",
                  borderRadius: "0.5rem",
                  fontWeight: 600,
                  cursor: "pointer",
                  fontSize: "1rem",
                }}
              >
                Proceed Anyway
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Admin lock override dialog - rendered first to appear on top */}
      {showOverrideDialog && (
        <div
          style={{
            position: "fixed",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: "rgba(0, 0, 0, 0.5)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 10000,
          }}
        >
          <div
            style={{
              backgroundColor: "white",
              borderRadius: "0.75rem",
              padding: "2rem",
              maxWidth: "450px",
              width: "90%",
              boxShadow: "0 20px 25px -5px rgba(0, 0, 0, 0.1)",
            }}
          >
            <div style={{ fontSize: "1.25rem", fontWeight: 600, marginBottom: "1.5rem", display: "flex", alignItems: "center", gap: "0.5rem" }}>
              <span>🔄</span> Admin Mode Lock Held
            </div>
            
            <div style={{ marginBottom: "1rem" }}>
              <div style={{ color: "#64748b", fontSize: "0.875rem", marginBottom: "0.25rem" }}>
                Admin mode is currently held by:
              </div>
              <div style={{ fontSize: "1.125rem", fontWeight: 500, color: "#1e293b" }}>
                "{overrideLockHolder}"
              </div>
            </div>
            
            <div style={{ marginBottom: "1.5rem", padding: "0.75rem", backgroundColor: "#f8fafc", borderRadius: "0.5rem" }}>
              <div style={{ fontSize: "0.875rem", color: "#64748b" }}>
                Available in: <strong style={{ color: "#1e293b", fontSize: "1.125rem" }}>{overrideTimeout}</strong> seconds
              </div>
            </div>
            
            <div style={{ display: "flex", gap: "0.75rem", marginBottom: "1rem" }}>
              <button
                onClick={async () => {
                  setShowOverrideDialog(false);
                  const acquired = await tryAcquireAdminLock();
                  if (acquired) {
                    setIsAdmin(true);
                  }
                }}
                disabled={overrideTimeout > 0}
                style={{
                  flex: 1,
                  padding: "0.75rem 1rem",
                  backgroundColor: overrideTimeout > 0 ? "#cbd5e1" : "#3b82f6",
                  color: "white",
                  border: "none",
                  borderRadius: "0.5rem",
                  fontWeight: 600,
                  cursor: overrideTimeout > 0 ? "not-allowed" : "pointer",
                  fontSize: "1rem",
                }}
              >
                Wait ({overrideTimeout}s)
              </button>

              <button
                onClick={async () => {
                  setShowOverrideDialog(false);
                  const acquired = await forceAcquireAdminLock();
                  if (acquired) {
                    setIsAdmin(true);
                  }
                }}
                style={{
                  flex: 1,
                  padding: "0.75rem 1rem",
                  backgroundColor: "#ef4444",
                  color: "white",
                  border: "none",
                  borderRadius: "0.5rem",
                  fontWeight: 600,
                  cursor: "pointer",
                  fontSize: "1rem",
                }}
              >
                Override Lock
              </button>
            </div>

            <button
              onClick={() => {
                debugClick("Override:Cancel");
                setShowOverrideDialog(false);
              }}
              style={{
                width: "100%",
                padding: "0.625rem 1rem",
                backgroundColor: "white",
                color: "#64748b",
                border: "1px solid #d1d5db",
                borderRadius: "0.5rem",
                fontWeight: 500,
                cursor: "pointer",
                fontSize: "0.875rem",
              }}
            >
              Cancel
            </button>
            
            <div style={{ color: "#f59e0b", fontSize: "0.875rem", display: "flex", alignItems: "center", gap: "0.5rem" }}>
              <span>⚠️</span> Dangerous: allows multiple admins simultaneously!
            </div>
          </div>
        </div>
      )}

      <div style={{ marginTop: "1rem" }}>
      {/* Server down mode indicator */}
      {currentMode === 'server_down' && (
        <div style={{
          backgroundColor: '#fef3c7',
          border: '1px solid #f59e0b',
          borderRadius: '0.375rem',
          padding: getScaledPadding(zoomLevel, 0.75, 1),
          marginBottom: '1rem',
          display: 'flex',
          alignItems: 'center',
          gap: getScaledGap(zoomLevel, 0.5),
          fontSize: getFontSize(zoomLevel),
        }}>
          <span style={{ color: '#92400e', fontWeight: '600' }}>⚠️ Server Down Mode</span>
          <span style={{ color: '#78350f' }}>Only game entry is available. Use Recalculate_Save when server is back online.</span>
        </div>
      )}
      {/* Mobile menu trigger */}
      <MobileMenu
         isOpen={isMobileMenuOpen}
         onClose={() => setIsMobileMenuOpen(false)}
         onFileAction={handleFileAction}
         onSort={handleSort}
         onRecalculateRatings={recalculateRatings}
         onCheckErrors={() => checkAllLaddersErrors()}
         onToggleAdmin={handleToggleAdmin}
         onSetZoom={handleSetZoom}
         onOpenSettings={() => setShowSettings?.(true)}
         onAddPlayer={handleAddPlayer}
         onBulkPaste={handleBulkPaste}
         onEnterGames={handleEnterGamesMenu}
         onRestoreBackup={isAdmin ? () => setShowRestoreBackupDialog(true) : undefined}
         onDeleteHiddenPlayers={isAdmin ? handleDeleteHiddenPlayers : undefined}
onAutoLetter={isAdmin ? handleAutoLetter : undefined}
           onPrintLabels={isAdmin ? handleOpenPrintLabels : undefined}
           isAdmin={isAdmin}
miniGamesHaveResults={miniGamesHaveResultsFlag}
           projectName={projectName}
          onSetTitle={handleSetTitle}
          availableMiniGames={availableMiniGames}
          serverUrl={splashServerUrl}
          hasAdminApiKey={!!splashApiKey}
          writePermission={writePermission}
          showRoundRobin={showRoundRobin}
          onToggleRoundRobin={() => setShowRoundRobin(prev => !prev)}
          hideHiddenPlayers={hideHiddenPlayers}
          onToggleHideHidden={() => setHideHiddenPlayers(prev => !prev)}
        />

      {/* Version mismatch warning banner */}
      {versionMismatch && (
        <div style={{
          backgroundColor: "#fef3c7",
          border: "1px solid #fbbf24",
          padding: "0.75rem 1rem",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "1rem",
        }}>
          <div style={{ display: "flex", alignItems: "center", gap: "0.75rem" }}>
            <span style={{ fontSize: "1.25rem" }}>⚠️</span>
            <span style={{ fontSize: "0.875rem", color: "#92400e" }}>
              Server version mismatch detected. Client and server versions do not match.
            </span>
          </div>
          <button
            onClick={() => setVersionMismatch?.(false)}
            style={{
              padding: "0.25rem 0.75rem",
              backgroundColor: "#f59e0b",
              color: "white",
              border: "none",
              borderRadius: "0.25rem",
              cursor: "pointer",
              fontSize: "0.875rem",
              fontWeight: 600,
            }}
          >
            Dismiss
          </button>
        </div>
       )}

       {/* Write error warning banner */}
       {writeErrors && (
        <div style={{
          backgroundColor: "#fef2f2",
          border: "1px solid #fecaca",
          padding: "0.75rem 1rem",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "1rem",
        }}>
          <div style={{ display: "flex", alignItems: "center", gap: "0.75rem" }}>
            <span style={{ fontSize: "1.25rem" }}>🔴</span>
            <div>
              <span style={{ fontSize: "0.875rem", color: "#991b1b", fontWeight: 600 }}>
                Server write failed ({writeErrors.count} consecutive)
              </span>
              <div style={{ fontSize: "0.75rem", color: "#b91c1c" }}>
                {writeErrors.message}
              </div>
            </div>
          </div>
          <button
            onClick={() => setWriteErrors(null)}
            style={{
              padding: "0.25rem 0.75rem",
              backgroundColor: "#ef4444",
              color: "white",
              border: "none",
              borderRadius: "0.25rem",
              cursor: "pointer",
              fontSize: "0.875rem",
              fontWeight: 600,
            }}
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Desktop combined header with menu and title */}
      <div className="desktop-header-hidden" style={{ display: "flex" }}>
        <MenuBar
          onFileAction={handleFileAction}
          onSort={handleSort}
          onRecalculateRatings={recalculateRatings}
onCheckErrors={() => checkAllLaddersErrors()}
          onToggleAdmin={handleToggleAdmin}
          onSetZoom={handleSetZoom}
          onOpenSettings={() => setShowSettings?.(true)}
          onOpenApiKey={() => setShowApiKeyDialog(true)}
          onAddPlayer={handleAddPlayer}
          onBulkPaste={handleBulkPaste}
          onEnterGames={handleEnterGamesMenu}
          onRestoreBackup={isAdmin ? () => setShowRestoreBackupDialog(true) : undefined}
          onDeleteHiddenPlayers={isAdmin ? handleDeleteHiddenPlayers : undefined}
onAutoLetter={isAdmin ? handleAutoLetter : undefined}
            onPrintLabels={isAdmin ? handleOpenPrintLabels : undefined}
            showRoundRobin={showRoundRobin}
          onToggleRoundRobin={() => setShowRoundRobin(prev => !prev)}
            hideHiddenPlayers={hideHiddenPlayers}
            onToggleHideHidden={() => setHideHiddenPlayers(prev => !prev)}
          isAdmin={isAdmin}
          zoomLevel={zoomLevel}
          projectName={projectName}
            onSetTitle={handleSetTitle}

            playerCount={players.length}
miniGamesHaveResults={miniGamesHaveResultsFlag}
            
            availableMiniGames={availableMiniGames}

          serverUrl={splashServerUrl}
          hasAdminApiKey={!!splashApiKey}
          writePermission={writePermission}
        />
      </div>

      {/* Mobile header with menu trigger */}
      <header
        className="mobile-menu-trigger"
        style={{
          background: isMiniGameTitle(projectName)
            ? "linear-gradient(135deg, #166534 0%, #22c55e 100%)"
            : !writePermission
              ? "linear-gradient(135deg, #1e40af 0%, #3b82f6 100%)"
              : "linear-gradient(135deg, #0f172a 0%, #334155 100%)",
          color: "white",
          padding: "1rem 2rem",
          marginBottom: "0.5rem",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "flex-start",
          flexDirection: "column",
          gap: "0.75rem",
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%" }}>
           <div>
             <h1 style={{ margin: 0, fontSize: "1.25rem", display: "flex", alignItems: "center", gap: "0.5rem" }}>
               <span>{projectName}</span>
               <span style={{ fontSize: "0.875rem", opacity: 0.8 }}>{getVersionString()}</span>
               {!writePermission && (
                 <span style={{ fontSize: "0.75rem", backgroundColor: "#ef4444", color: "white", padding: "0.125rem 0.5rem", borderRadius: "0.25rem", fontWeight: 600 }}>
                   VIEW-ONLY
                 </span>
               )}
             </h1>
           </div>
          <div style={{ display: "flex", gap: "1rem", alignItems: "center" }}>
            <div>
              <span
                style={{ fontSize: "0.75rem", color: "rgba(255, 255, 255, 0.7)" }}
              >
                Total Players
              </span>
              <div style={{ fontSize: "1rem", fontWeight: "600" }}>
                {players.length}
              </div>
            </div>
<button
               onClick={() => { debugClick("Mobile Menu"); setIsMobileMenuOpen(true); }}
              style={{
                background: "rgba(255, 255, 255, 0.1)",
                color: "white",
                border: "1px solid rgba(255, 255, 255, 0.2)",
                padding: "0.5rem",
                borderRadius: "0.25rem",
                cursor: "pointer",
              }}
            >
              <MenuIcon size={24} />
            </button>
          </div>
        </div>
{isMiniGameTitle(projectName) && (
          <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
<button
                onClick={() => {
                  debugClick("MiniGame:Enter Games");
                  handleEnterGamesMenu();
                }}
               style={{
                 padding: "0.375rem 0.75rem",
                 backgroundColor: "#16a34a",
                 color: "white",
                 border: "none",
                 borderRadius: "0.25rem",
                 cursor: "pointer",
                 fontSize: "0.75rem",
                 fontWeight: 600,
               }}
             >
               Enter Games
             </button>
<button
                onClick={() => {
                  debugClick("MiniGame:Recalculate");
                  recalculateRatings();
                }}
               style={{
                 padding: "0.375rem 0.75rem",
                 backgroundColor: "#0284c7",
                 color: "white",
                 border: "none",
                 borderRadius: "0.25rem",
                 cursor: "pointer",
                 fontSize: "0.75rem",
                 fontWeight: 600,
               }}
             >
               Recalculate_Save
             </button>
           </div>
         )}
      </header>

      {/* Hidden file input */}
      <input
        type="file"
        ref={fileInputRef}
        accept=".txt,.tab,.xls"
        style={{ display: "none" }}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) {
            setLastFile(file);
            loadPlayers(file);
          }
        }}
      />

      {/* Responsive styles */}
      <style>{`
        @media (max-width: 767px) {
          .mobile-menu-trigger {
            display: flex !important;
          }
          .desktop-header-hidden {
            display: none !important;
          }
        }
        @media (min-width: 768px) {
          .mobile-menu-trigger {
            display: none !important;
          }
          .desktop-header-hidden {
            display: flex !important;
          }
        }
      `}</style>

      <style>{`
        .ladder-table thead th {
          position: sticky;
          top: 0;
          z-index: 10;
        }
      `}</style>

      <div
        style={{
          overflow: "auto",
          maxHeight: "calc(100dvh - 80px)",
          border: "1px solid #cbd5e1",
          borderRadius: "0.5rem",
        }}
      >
        <table
          className="ladder-table"
          style={{
            width: "100%",
            borderCollapse: "collapse",
            fontSize: getFontSize(zoomLevel),
          }}
        >
          <thead>
            <tr>
              {/* [LadderForm Column Headers] */}
              <th
                key="head-rank"
                title={tt("Player rank on the ladder")}
                style={{
                  padding: getScaledPadding(zoomLevel, 0.5, 0.75),
                  textAlign: "right",
                  fontWeight: "500",
                  borderBottom: `2px solid ${headerBorder}`,
                  backgroundColor: headerBg,
                  color: "white",
                }}
              >
                Rnk
              </th>
              <th
                key="head-group"
                title={tt("Player group (A1-A8, I1-I8, Z1-Z8, etc.)")}
                style={{
                  padding: getScaledPadding(zoomLevel, 0.5, 0.75),
                  textAlign: "left",
                  fontWeight: "500",
                  borderBottom: `2px solid ${headerBorder}`,
                  backgroundColor: headerBg,
                  color: "white",
                }}
              >
                Group
              </th>
              <th
                key="head-lastName"
                title={tt("Player last name")}
                style={{
                  padding: getScaledPadding(zoomLevel, 0.5, 0.75),
                  textAlign: "left",
                  fontWeight: "500",
                  borderBottom: `2px solid ${headerBorder}`,
                  backgroundColor: headerBg,
                  color: "white",
                }}
              >
                Last Name
              </th>
              <th
                key="head-firstName"
                title={tt("Player first name")}
                style={{
                  padding: getScaledPadding(zoomLevel, 0.5, 0.75),
                  textAlign: "left",
                  fontWeight: "500",
                  borderBottom: `2px solid ${headerBorder}`,
                  backgroundColor: headerBg,
                  color: "white",
                }}
              >
                First Name
              </th>
              <th
                key="head-rating"
                title={tt("Rating before today's games")}
                style={{
                  padding: getScaledPadding(zoomLevel, 0.5, 0.75),
                  textAlign: "right",
                  fontWeight: "500",
                  borderBottom: `2px solid ${headerBorder}`,
                  backgroundColor: headerBg,
                  color: "white",
                }}
              >
                Previous Rating
              </th>
              <th
                key="head-nRating"
                title={tt("Calculated rating after today's games")}
                style={{
                  padding: getScaledPadding(zoomLevel, 0.5, 0.75),
                  textAlign: "right",
                  fontWeight: "500",
                  borderBottom: `2px solid ${headerBorder}`,
                  backgroundColor: headerBg,
                  color: "white",
                }}
              >
                 New Rating
               </th>
               <th
                 key="head-trophy"
                  title={tt("Trophy eligibility flag -ineligible +eligible")}
                 style={{
                   padding: getScaledPadding(zoomLevel, 0.5, 0.75),
                   textAlign: "center",
                   fontWeight: "500",
borderBottom: `2px solid ${headerBorder}`,
                  backgroundColor: headerBg,
                   color: "white",
                   width: "40px",
                 }}
               >
                 T
               </th>
               {isAdmin && (
                <>
                  <th
                    key="head-grade"
                    title={tt("Player grade level")}
                    style={{
                      padding: getScaledPadding(zoomLevel, 0.5, 0.75),
                      textAlign: "right",
                      fontWeight: "500",
borderBottom: `2px solid ${headerBorder}`,
                       backgroundColor: headerBg,
                      color: "white",
                    }}
                  >
                    Gr
                  </th>
                  <th
                    key="head-num_games"
                    title={tt("Number of games played")}
                    style={{
                      padding: getScaledPadding(zoomLevel, 0.5, 0.75),
                      textAlign: "right",
                      fontWeight: "500",
borderBottom: `2px solid ${headerBorder}`,
                       backgroundColor: headerBg,
                      color: "white",
                    }}
                  >
                    Gms
                  </th>
                  <th
                    key="head-attendance"
                    title={tt("Attendance record")}
                    style={{
                      padding: getScaledPadding(zoomLevel, 0.5, 0.75),
                      textAlign: "right",
                      fontWeight: "500",
borderBottom: `2px solid ${headerBorder}`,
                       backgroundColor: headerBg,
                      color: "white",
                      width: "60px",
                    }}
                  >
                    Attend
                  </th>
                  <th
                    key="head-phone"
                    title={tt("Player phone number")}
                    style={{
                      padding: getScaledPadding(zoomLevel, 0.5, 0.75),
                      textAlign: "left",
                      fontWeight: "500",
borderBottom: `2px solid ${headerBorder}`,
                       backgroundColor: headerBg,
                      color: "white",
                    }}
                  >
                    Phone
                  </th>
                  <th
                    key="head-info"
                    title={tt("Additional player information")}
                    style={{
                      padding: getScaledPadding(zoomLevel, 0.5, 0.75),
                      textAlign: "left",
                      fontWeight: "500",
borderBottom: `2px solid ${headerBorder}`,
                       backgroundColor: headerBg,
                      color: "white",
                      width: "30px",
                    }}
                  >
                    I
                  </th>
                  <th
                    key="head-school"
                    title={tt("School Room")}
                    style={{
                      padding: getScaledPadding(zoomLevel, 0.5, 0.75),
                      textAlign: "left",
                      fontWeight: "500",
borderBottom: `2px solid ${headerBorder}`,
                       backgroundColor: headerBg,
                      color: "white",
                      width: "30px",
                    }}
                  >
                    S
                  </th>
                  <th
                    key="head-room"
                    title={tt("Player room assignment")}
                    style={{
                      padding: getScaledPadding(zoomLevel, 0.5, 0.75),
                      textAlign: "left",
                      fontWeight: "500",
borderBottom: `2px solid ${headerBorder}`,
                       backgroundColor: headerBg,
                      color: "white",
                      width: "30px",
                    }}
                  >
                    R
                  </th>
                </>
              )}
              {Array.from({ length: 31 }).map((_, round) => {
                  const rrRanks = effectiveShowRoundRobin ? visiblePlayers.map(p => p.rank) : [];
                  const rrRank = rrRanks[round];
                  return (
                <th
                  key={`head-round-${round}`}
                  title={tt(`Game result for round ${round + 1}. Enter: W (win), L (loss), D (draw), or blank`)}
                  style={{
                    padding: getScaledPadding(zoomLevel, 0.5, 0.75),
                    textAlign: "center",
                    fontWeight: "500",
                    borderBottom: `2px solid ${headerBorder}`,
                    backgroundColor: headerBg,
                    color: "white",
                    display: effectiveShowRoundRobin && !rrRank ? "none" : "table-cell",
                  }}
                >
                  {effectiveShowRoundRobin ? rrRank : `Round ${round + 1}`}
                </th>
              );
              })}
            </tr>
          </thead>
          <tbody>
            {players
              .filter(p => !isHiddenPlayer(p))
              .map((player, rowIndex) => {
              const gameResults =
                player.gameResults || [...DEFAULT_GAME_RESULTS];

              return (
                <tr
                  key={`${player.rank}-${player.lastName}-${player.firstName}`}
                  style={{
                    backgroundColor:
                      rowIndex % 2 >= 1 ? "#f8fafc" : "transparent",
                  }}
                >
                 {["rank","group","lastName","firstName","rating","nRating","grade","num_games","attendance","phone","info","school","room"]
                     .filter((_, i) => i < (isAdmin ? 13 : 6))
                     .map((field, col) => {
                       const cellValue = field === "rank" ? player.rank : 
                                          field === "group" ? player.group :
                                          field === "lastName" ? player.lastName :
                                          field === "firstName" ? player.firstName :
                                          field === "rating" ? (player.rating || "") :
                                          field === "nRating" ? (player.nRating || "") :
                                          field === "grade" ? player.grade :
                                          field === "num_games" ? player.num_games :
                                          field === "attendance" ? player.attendance :
                                          field === "phone" ? player.phone :
                                          field === "info" ? player.info :
                                          field === "school" ? player.school :
                                          field === "room" ? player.room : "";
                        if (field === "nRating") {
                          return (
                            <React.Fragment key={`${rowIndex}-${col}`}>
                              <td
                                key={`${rowIndex}-${col}`}
                            style={{
                              padding: getScaledPadding(zoomLevel, 0.5, 0.75),
                              borderBottom: "1px solid #e2e8f0",
                              verticalAlign: "middle",
                              borderRight: "1px solid #e2e8f0",
                              backgroundColor:
                                rowIndex % 2 >= 1 ? "#f8fafc" : "transparent",
                              textAlign: "right",
                            }}
                         >
                           {isAdmin ? (
                              <span
                                contentEditable={true}
                                suppressContentEditableWarning={true}
                                data-cell={`player-${player.rank}-5`}
onBlur={(e) => {
                                      const value = (e.target.textContent || "").replace(/\n/g, "");
                                      const val = parseInt(value) || 0;
                                      e.target.textContent = String(Math.abs(val));
                                      const origLastName = player.lastName;
                                      const origFirstName = player.firstName;
                                     setPlayers((prevPlayers) =>
                                        prevPlayers.map(
                                          (p) =>
                                            p.rank === player.rank
                                              ? { ...p, nRating: Math.abs(val) }
                                              : p,
                                        ),
                                      );
                                       scheduleDebouncedSaveAndPropagate(player.rank, origLastName, origFirstName, { nRating: Math.abs(val) });
                                    }}
onPaste={(e) => {
                                 const text = e.clipboardData.getData('text').trim();
                                 if (text === "-") {
                                   return;
                                 }
                                 e.preventDefault();
                               setPlayers((prevPlayers) =>
                                    prevPlayers.map(
                                      (p) =>
                                        p.rank === player.rank
                                          ? { ...p, nRating: parseInt(text) || 0 }
                                          : p,
                                    ),
                                  );
                               }}
                          onKeyDown={(e) => {
                                   if (e.key === "Enter") {
                                     e.preventDefault();
                                     const current = e.currentTarget as HTMLElement;
                                     current.blur();
                                     setTimeout(() => {
                                       moveFocusDown(current);
                                     }, 10);
                                   } else if (e.key === "Tab") {
                                    e.preventDefault();
                                    const current = e.currentTarget as HTMLElement;
                                    current.blur();
                                    setTimeout(() => {
                                      const targetCol = e.shiftKey ? 4 : 6;
                                      const targetCell = document.querySelector(`[data-cell="player-${player.rank}-${targetCol}"]`) as HTMLElement;
                                      if (targetCell) targetCell.focus();
                                    }, 10);
                                  } else if (e.key === "Escape") {
                                    e.preventDefault();
                                    e.currentTarget.blur();
                                  }
                                }}
                              >
                                {cellValue}
                              </span>
                           ) : (
                              cellValue
                            )}
                          </td>
                          <td
                             key={`${rowIndex}-trophy`}
                             style={{
                               padding: getScaledPadding(zoomLevel, 0.5, 0.75),
                               borderBottom: "1px solid #e2e8f0",
                               verticalAlign: "middle",
                               borderRight: "1px solid #e2e8f0",
                               backgroundColor: rowIndex % 2 >= 1 ? "#f8fafc" : "transparent",
                               textAlign: "center",
                               width: "40px",
                             }}
                           >
                           {isAdmin ? (
                                 <span
                                   contentEditable={true}
                                   suppressContentEditableWarning={true}
                                   data-cell={`player-${player.rank}-6`}
                                   style={{ cursor: "text" }}
                                   onPaste={(e) => {
                                      const text = e.clipboardData.getData('text').trim();
                                      e.preventDefault();
                                      const origLastName = player.lastName;
                                      const origFirstName = player.firstName;
                                      setPlayers((prevPlayers) =>
                                         prevPlayers.map(
                                           (p) =>
                                             p.rank === player.rank
                                               ? { ...p, trophyEligible: normalizeTrophy(text) }
                                               : p,
                                         ),
                                       );
                                       scheduleDebouncedSaveAndPropagate(player.rank, origLastName, origFirstName, { trophyEligible: normalizeTrophy(text) });
                                    }}
                                 onKeyDown={(e) => {
                                        if (e.key === "Enter") {
                                          e.preventDefault();
                                          const current = e.currentTarget as HTMLElement;
                                          const value = (current.textContent || "").trim();
                                          const origLastName = player.lastName;
                                          const origFirstName = player.firstName;
                                          setPlayers((prevPlayers) =>
                                             prevPlayers.map(
                                               (p) =>
                                                 p.rank === player.rank
                                                   ? { ...p, trophyEligible: normalizeTrophy(value) }
                                                   : p,
                                             ),
                                           );
                                           scheduleDebouncedSaveAndPropagate(player.rank, origLastName, origFirstName, { trophyEligible: normalizeTrophy(value) });
                                           current.blur();
                                           setTimeout(() => {
                                             moveFocusDown(current);
                                           }, 10);
                                        } else if (e.key === "Tab") {
                                          e.preventDefault();
                                          const current = e.currentTarget as HTMLElement;
                                          const value = (current.textContent || "").trim();
                                          const origLastName = player.lastName;
                                          const origFirstName = player.firstName;
                                          setPlayers((prevPlayers) =>
                                             prevPlayers.map(
                                               (p) =>
                                                 p.rank === player.rank
                                                   ? { ...p, trophyEligible: normalizeTrophy(value) }
                                                   : p,
                                             ),
                                           );
                                           scheduleDebouncedSaveAndPropagate(player.rank, origLastName, origFirstName, { trophyEligible: normalizeTrophy(value) });
                                           current.blur();
                                           setTimeout(() => {
                                             const targetCol = e.shiftKey ? 5 : 7;
                                            const targetCell = document.querySelector(`[data-cell="player-${player.rank}-${targetCol}"]`) as HTMLElement;
                                            if (targetCell) targetCell.focus();
                                          }, 10);
                                        } else if (e.key === "Escape") {
                                         e.preventDefault();
                                         e.currentTarget.blur();
                                       }
                                     }}
                                   onBlur={(e) => {
                                       const value = (e.target.textContent || "").trim();
                                       const origLastName = player.lastName;
                                       const origFirstName = player.firstName;
                                       setPlayers((prevPlayers) =>
                                          prevPlayers.map(
                                            (p) =>
                                              p.rank === player.rank
                                                ? { ...p, trophyEligible: normalizeTrophy(value) }
                                                : p,
                                          ),
                                        );
                                        scheduleDebouncedSaveAndPropagate(player.rank, origLastName, origFirstName, { trophyEligible: normalizeTrophy(value) });
                                      }}
                                 >
                                   {player.trophyEligible !== false ? "+" : "-"}
                                 </span>
                               ) : (
                                 player.trophyEligible !== false ? "+" : "-"
                               )}
                           </td>
                         </React.Fragment>
                       );
                     }
                    const narrowFields = ["attendance", "info", "school", "room"];
                      const numericFields = ["rank", "rating", "grade", "num_games", "attendance"];
                      const cellWidth = isAdmin && narrowFields.includes(field) ? "40px" : undefined;
                      const isNumeric = numericFields.includes(field);
                      return (
                        <td
                          key={`${rowIndex}-${col}`}
                          style={{
                            padding: getScaledPadding(zoomLevel, 0.5, 0.75),
                            borderBottom: "1px solid #e2e8f0",
                            verticalAlign: "middle",
                            borderRight: "1px solid #e2e8f0",
                            backgroundColor:
                              rowIndex % 2 >= 1 ? "#f8fafc" : "transparent",
                            width: cellWidth,
                            textAlign: isNumeric ? "right" : "left",
                          }}
                        >
                       {isAdmin && writePermission ? (
                            <span
                              contentEditable={field !== "rank"}
                              suppressContentEditableWarning={true}
                              data-cell={`player-${player.rank}-${INLINE_FIELD_ORDER.indexOf(field)}`}
onBlur={(e) => {
                                  let value = (e.target.textContent || "").replace(/\n/g, "");
                                  const numericFields = ["rating", "nRating", "num_games", "attendance"];
                                  if (numericFields.includes(field)) {
                                    const numVal = parseInt(value) || 0;
                                    e.target.textContent = String(numVal);
                                    value = String(numVal);
                                  } else {
                                    e.target.textContent = value;
                                  }
                                  const origLastName = player.lastName;
                                  const origFirstName = player.firstName;
                                  const updates: Record<string, unknown> = {};
                                  const getUpdatedFields = (_p: typeof player): Partial<typeof player> => {
                                    switch (field) {
                                      case "group": return { group: value };
                                      case "lastName": return { lastName: value };
                                      case "firstName": return { firstName: value };
                                      case "rating": return { rating: parseInt(value) || 0 };
                                      case "grade": return { grade: value };
                                      case "num_games": return { num_games: parseInt(value) || 0 };
                                      case "attendance": return { attendance: parseInt(value) || 0 };
                                      case "phone": return { phone: value };
                                      case "info": return { info: value };
                                      case "school": return { school: value };
                                      case "room": return { room: value };
                                      default: return {};
                                    }
                                  };
                                  const newFields = getUpdatedFields(player);
                                  Object.assign(updates, newFields);
                                  setPlayers((prevPlayers) =>
                                    prevPlayers.map(
                                      (p) =>
                                        p.rank === player.rank
                                          ? { ...p, ...getUpdatedFields(p) }
                                          : p,
                                    ),
                                  );
                                  if (Object.keys(updates).length > 0) {
                                    scheduleDebouncedSaveAndPropagate(player.rank, origLastName, origFirstName, updates);
                                  }
                                }}
                            onPaste={(e) => {
                              const text = e.clipboardData.getData('text');
                              const rows = text.split('\n').filter(r => r.trim());
                              if (rows.length <= 1) return;
                              e.preventDefault();
                              handleMainTablePaste(e, player.rank, INLINE_FIELD_ORDER.indexOf(field));
                            }}
                           onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                   e.preventDefault();
                                   const current = e.currentTarget as HTMLElement;
                                   current.blur();
                                   setTimeout(() => {
                                     moveFocusDown(current);
                                   }, 10);
                                 } else if (e.key === "Tab") {
                                  e.preventDefault();
                                  const current = e.currentTarget as HTMLElement;
                                  current.blur();
                                  setTimeout(() => {
                                    moveFocus(current, e.shiftKey ? 'prev' : 'next');
                                  }, 10);
                                } else if (e.key === "Escape") {
                                  e.preventDefault();
                                  e.currentTarget.blur();
                                }
                              }}
                            >
                              {cellValue}
                            </span>
                        ) : (
                          cellValue
                        )}
                      </td>
                    );
                  })}
{gameResults.map((result, gCol) => {
                     // Round Robin: columns represent actual player ranks, show W/L
                        const rrOpponent = effectiveShowRoundRobin ? visiblePlayers[gCol]?.rank : 0;
                       const rrResult = effectiveShowRoundRobin && rrOpponent && rrOpponent !== player.rank
                         ? rrLookup[player.rank]?.[rrOpponent] ?? null
                         : null;
                      const displayValue = getCellDisplayValue(player.rank, gCol, result);
                      const tempResult = tempGameResult &&
                          tempGameResult.playerRank === player.rank &&
                          tempGameResult.round === gCol
                        ? tempGameResult.resultString
                        : "";
                      return (
<td
                          key={`game-${player.rank}-${gCol}`}
                          style={{
                            padding: getScaledPadding(zoomLevel, 0.5, 0.75),
                            borderBottom: "1px solid #e2e8f0",
                            verticalAlign: "middle",
                            borderRight: "1px solid #e2e8f0",
                            display: effectiveShowRoundRobin && !rrOpponent ? "none" : "table-cell",
                            backgroundColor:
                              !effectiveShowRoundRobin &&
                              entryCell &&
                              entryCell.playerRank === player.rank &&
                              entryCell.round === gCol
                                ? "#fef3c7"
                                : rowIndex % 2 >= 1
                                 ? "#f8fafc"
                                 : "transparent",
fontSize: getFontSize(zoomLevel),
                            cursor: effectiveShowRoundRobin ? "default" : (isAdmin ? "default" : "pointer"),
borderColor:
                              !effectiveShowRoundRobin &&
                              entryCell &&
                              entryCell.playerRank === player.rank &&
                              entryCell.round === gCol
                                ? "#f59e0b"
                                : tempGameResult &&
                                   tempGameResult.playerRank === player.rank &&
                                   tempGameResult.round === gCol
                                 ? "#3b82f6"
                                 : "#e2e8f0",
                         }}
                         >
                             {effectiveShowRoundRobin ? (
                                <span
                                  data-cell={`player-${player.rank}-game-${gCol}`}
                                  onClick={() => console.log(`[RR] player=${player.rank}, opponent=${rrOpponent}, round=${gCol + 1}, result="${result}", rrResult="${rrResult}"`)}
                                  style={{ cursor: "pointer" }}
                                >
                                  {rrOpponent === player.rank ? "*" : (rrResult || "")}
                                </span>
                            ) : isAdmin ? (
                              // Admin mode: always allow editing any game result cell
                              <span
                                contentEditable={true}
                                suppressContentEditableWarning={true}
                                data-cell={`player-${player.rank}-game-${gCol}`}
                                style={{ cursor: "text" }}
                                onClick={() => {
                                  setEntryCell({
                                    playerRank: player.rank,
                                    round: gCol,
                                  });
                                }}
                                onPaste={(e) => {
                                  const text = e.clipboardData.getData('text');
                                  const rows = text.split('\n').filter(r => r.trim());
                                  if (rows.length <= 1) return;
                                  e.preventDefault();
                                  handleGameCellPaste(e, player.rank, gCol);
                                }}
                               onKeyDown={(e) => {
                                   if (e.key === "Enter") {
                                     e.preventDefault();
                                     const current = e.currentTarget as HTMLElement;
                                     current.blur();
                                     setTimeout(() => {
                                       moveFocus(current, 'next');
                                     }, 10);
                                   } else if (e.key === "Tab") {
                                     e.preventDefault();
                                     const current = e.currentTarget as HTMLElement;
                                     current.blur();
                                     setTimeout(() => {
                                       moveFocus(current, e.shiftKey ? 'prev' : 'next');
                                     }, 10);
                                   } else if (e.key === "Escape") {
                                     e.preventDefault();
                                     e.currentTarget.blur();
                                   }
                                 }}
                                  onBlur={(e) => {
                                     const value = e.target.textContent || "";
                                     setPlayers((prevPlayers) => {
                                       const updated = prevPlayers.map(
                                         (p) =>
                                           p.rank === player.rank
                                             ? {
                                                 ...p,
                                                 gameResults: [
                                                   ...(p.gameResults || [...DEFAULT_GAME_RESULTS]),
                                                 ].map((r, i) =>
                                                   i === gCol ? value.trim() || null : r,
                                                 ),
                                               }
                                             : p,
                                       );
                                       playersRef.current = updated;
                                       scheduleGameCellSave();
                                       return updated;
                                     });
                                   }}
                              >
                                   {displayValue}
                                </span>
                              ) : (
                                // User mode: only editable when entryCell points to this cell and write permission
                                 <span
                                   contentEditable={!!(entryCell && entryCell.playerRank === player.rank && entryCell.round === gCol) && writePermission}
                                  suppressContentEditableWarning={true}
                                  data-cell={`player-${player.rank}-game-${gCol}`}
                                  style={{ cursor: "text" }}
                                 onClick={() => {
                                   const result = players.find(p => p.rank === player.rank)?.gameResults?.[gCol] || '';

if (result.endsWith('_')) {
                                     const emptyCell = findFirstEmptyCell();
                                     if (emptyCell) {
                                       setEntryCell(emptyCell);
                                       return;
                                     }
                                   }

                                   setEntryCell({
                                      playerRank: player.rank,
                                      round: gCol,
                                    });
                                 }}
                                 onPaste={(e) => {
                                   const text = e.clipboardData.getData('text');
                                   const rows = text.split('\n').filter(r => r.trim());
                                   if (rows.length <= 1) return;
                                   e.preventDefault();
                                   handleGameCellPaste(e, player.rank, gCol);
                                 }}
                               onKeyDown={(e) => {
                                    if (e.key === "Enter") {
                                      e.preventDefault();
                                      const current = e.currentTarget as HTMLElement;
                                      current.blur();
                                      setTimeout(() => {
                                        moveFocusDown(current);
                                      }, 10);
                                    } else if (e.key === "Tab") {
                                      e.preventDefault();
                                      const current = e.currentTarget as HTMLElement;
                                      current.blur();
                                      setTimeout(() => {
                                        moveFocus(current, e.shiftKey ? 'prev' : 'next');
                                      }, 10);
                                    } else if (e.key === "Escape") {
                                      e.preventDefault();
                                      e.currentTarget.blur();
                                    }
                                  }}
                                onBlur={(e) => {
                                    const value = e.target.textContent || "";
                                    setPlayers((prevPlayers) => {
                                      const updated = prevPlayers.map(
                                        (p) =>
                                          p.rank === player.rank
                                            ? {
                                                ...p,
                                                gameResults: [
                                                  ...(p.gameResults || [...DEFAULT_GAME_RESULTS]),
                                                ].map((r, i) =>
                                                  i === gCol ? value.trim() || null : r,
                                                ),
                                              }
                                            : p,
                                      );
                                      playersRef.current = updated;
                                      scheduleGameCellSave();
                                      return updated;
                                    });
                                  }}
                             >
                                 {displayValue}{tempResult}
                               </span>
                            )}
                         </td>
                      );
                    })}
                  {Array.from({
                    length: Math.max(0, 20 - gameResults.length),
                  }).map((_, emptyCol) => (
                    <td
                      key={`empty-${player.rank}-${emptyCol}-${isAdmin}`}
                      style={{
                        padding: getScaledPadding(zoomLevel, 0.5, 0.75),
                        borderBottom: "1px solid #e2e8f0",
                        verticalAlign: "middle",
                        backgroundColor:
                          rowIndex % 2 >= 1 ? "#f8fafc" : "transparent",
                      }}
                    ></td>
                  ))}
                </tr>
              );
            })}
        {isAdmin && (
               <tr style={{ backgroundColor: "#f0f9ff" }}>
                  {["rank","group","lastName","firstName","rating","nRating","trophyEligible","grade","num_games","attendance","phone","info","school","room"].map((field, colIndex) => {
                      const isEditable = field !== "rank" && writePermission;
                      if (field === "trophyEligible") {
                         return (
                           <td
                             key={`empty-trophy-${isAdmin}`}
                             data-empty-cell={6}
                             contentEditable={true}
                             suppressContentEditableWarning={true}
                             onPaste={(e) => {
                                const text = e.clipboardData.getData('text').trim();
                                e.preventDefault();
                                setEmptyPlayerRow(prev => ({
                                  ...prev,
                                  trophyEligible: normalizeTrophy(text)
                                }));
                              }}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  e.preventDefault();
                                  const value = (e.currentTarget as HTMLElement).textContent?.trim() || "";
                                  setEmptyPlayerRow(prev => ({
                                    ...prev,
                                    trophyEligible: normalizeTrophy(value)
                                  }));
                                  (document.querySelector('[data-empty-cell="7"]') as HTMLElement)?.focus();
                                } else if (e.key === "Tab") {
                                  e.preventDefault();
                                  const value = (e.currentTarget as HTMLElement).textContent?.trim() || "";
                                  setEmptyPlayerRow(prev => ({
                                    ...prev,
                                    trophyEligible: normalizeTrophy(value)
                                  }));
                                  const targetCol = e.shiftKey ? 5 : 7;
                                  (document.querySelector(`[data-empty-cell="${targetCol}"]`) as HTMLElement)?.focus();
                                } else if (e.key === "Escape") {
                                  e.preventDefault();
                                  e.currentTarget.blur();
                                }
                              }}
                              onBlur={(e) => {
                                const value = (e.target.textContent || "").trim();
                                setEmptyPlayerRow(prev => ({
                                  ...prev,
                                  trophyEligible: normalizeTrophy(value)
                                }));
                              }}
                             style={{
                               textAlign: "center",
                               borderBottom: "2px solid #3b82f6",
                               color: "#94a3b8",
                               fontStyle: "italic",
                               fontSize: "0.875rem",
                               width: "40px",
                               cursor: "text",
                             }}
                           >
                             {emptyPlayerRow.trophyEligible !== false ? "+" : "-"}
                           </td>
                         );
                       }
                      return (
                       <td
                           key={`empty-${colIndex}-${isAdmin}`}
                           data-empty-cell={colIndex}
                           contentEditable={isEditable}
                           suppressContentEditableWarning={true}
                           onPaste={(e) => {
                             if (!isEditable) return;
                             const text = e.clipboardData.getData('text');
                             const result = handleInlinePaste(text, colIndex, players);
                            
                            if (result.createdPlayers.length > 0) {
                              e.preventDefault();
                              const updatedPlayers = [...players, ...result.createdPlayers];
                              setPlayers(updatedPlayers);
                              savePlayers(updatedPlayers, true).catch((err) => {
                                console.error("Failed to save added players:", err);
                                showToast("Save failed — added players may not persist", 4000);
                              });
                              showToast(`${result.createdPlayers.length} player${result.createdPlayers.length > 1 ? 's' : ''} added`);
                              
                              if (result.remainingCols) {
                                const newGameResults = [...DEFAULT_GAME_RESULTS];
                                const newEmptyRow = {
                                  firstName: "", lastName: "", group: "", rating: 0, nRating: 0,
                                  trophyEligible: true, grade: "", num_games: 0, attendance: 0,
                                  phone: "", info: "", school: "", room: "",
                                  gameResults: newGameResults,
                                } as typeof emptyPlayerRow;
                                
                                const lastPlayer = players[players.length - 1];
                                for (let j = 0; j < result.remainingCols.length; j++) {
                                  const fieldIndex = colIndex + j;
                                  if (fieldIndex < INLINE_FIELD_ORDER.length) {
                                    const field = INLINE_FIELD_ORDER[fieldIndex];
                                    if (field !== "rank") {
                                      if (field === "rating" || field === "nRating" || field === "num_games" || field === "attendance") {
                                        (newEmptyRow as any)[field] = parseInt(result.remainingCols[j]) || 0;
                                      } else {
                                        (newEmptyRow as any)[field] = result.remainingCols[j].trim();
                                      }
                                    }
                                  }
                                }
                                
                                if (!newEmptyRow.group && lastPlayer?.group) newEmptyRow.group = lastPlayer.group;
                                if (!newEmptyRow.grade && lastPlayer?.grade) newEmptyRow.grade = lastPlayer.grade;
                                if (!newEmptyRow.phone && lastPlayer?.phone) newEmptyRow.phone = lastPlayer.phone;
                                if (!newEmptyRow.info && lastPlayer?.info) newEmptyRow.info = lastPlayer.info;
                                if (!newEmptyRow.school && lastPlayer?.school) newEmptyRow.school = lastPlayer.school;
                                if (!newEmptyRow.room && lastPlayer?.room) newEmptyRow.room = lastPlayer.room;
                                
                                setEmptyPlayerRow(newEmptyRow);
                                emptyPlayerRowRef.current = newEmptyRow;
                                
                                document.querySelectorAll('[data-empty-cell]').forEach((cell) => {
                                  cell.textContent = '';
                                });
                                
                                const firstFilledCol = result.remainingCols.findIndex((_c, idx) => {
                                  const field = INLINE_FIELD_ORDER[colIndex + idx];
                                  if (!field || field === "rank") return false;
                                  return (newEmptyRow as any)[field] && String((newEmptyRow as any)[field]).trim();
                                });
                                const focusCol = firstFilledCol >= 0 ? colIndex + firstFilledCol + 1 : colIndex + 1;
                                const focusCell = document.querySelector(`[data-empty-cell="${focusCol}"]`) as HTMLElement;
                                if (focusCell) focusCell.focus();
                              }
                            }
                          }}
                          onKeyDown={(e) => {
                             if (e.key === "Enter" && e.ctrlKey) {
                               e.preventDefault();
                               const currentValues = { ...emptyPlayerRowRef.current };
                               if ((currentValues.firstName || "").trim() && (currentValues.lastName || "").trim()) {
                                 const gameData = currentValues as typeof emptyPlayerRow & { rank?: number };
                                 const newPlayer: PlayerData = {
                                    rank: 0,
                                    nRating: Math.abs(currentValues.nRating || 1),
                                    trophyEligible: emptyPlayerRowRef.current.trophyEligible !== false,
                                    gameResults: currentValues.gameResults,
                                   group: gameData.group,
                                   lastName: gameData.lastName,
                                   firstName: gameData.firstName,
                                   rating: gameData.rating,
                                   grade: gameData.grade,
                                   num_games: gameData.num_games,
                                   attendance: gameData.attendance,
                                   phone: gameData.phone,
                                   info: gameData.info,
                                   school: gameData.school,
                                   room: gameData.room,
                                 };
                                 let updatedResult: PlayerData[] = [];
                                  console.debug('[DEBUG CTRL+ENTER] players.length=', players.length, 'ranks:', players.map(p => p.rank).join(','));
                                  console.debug('[DEBUG CTRL+ENTER] newPlayer:', newPlayer.firstName, newPlayer.lastName);
                                  setPlayers((prevPlayers) => {
                                    console.debug('[DEBUG CTRL+ENTER] prevPlayers.length=', prevPlayers.length, 'ranks:', prevPlayers.map(p => p.rank).join(','));
                                    const newRank = findNextRank(prevPlayers, undefined, 'CTRL+ENTER');
                                    const rankedPlayer = { ...newPlayer, rank: newRank };
                                    updatedResult = [...prevPlayers, rankedPlayer];
                                    console.debug('[DEBUG CTRL+ENTER] assigned rank=', newRank, 'total players=', updatedResult.length);
                                    savePlayers(updatedResult, true).catch((err) => {
                                      console.error("Failed to save added player:", err);
                                      showToast("Save failed — added player may not persist", 4000);
                                    });
                                    return updatedResult;
                                  });
                                 const emptyReset = {
                                   firstName: "", lastName: "", group: "", rating: 0, nRating: 0,
                                   trophyEligible: true, grade: "", num_games: 0, attendance: 0,
                                   phone: "", info: "", school: "", room: "",
                                    gameResults: [...DEFAULT_GAME_RESULTS],
                                 } as typeof emptyPlayerRow;
                                 setEmptyPlayerRow(emptyReset);
                                 emptyPlayerRowRef.current = emptyReset;
                                 document.querySelectorAll('[data-empty-cell]').forEach((cell) => {
                                   cell.textContent = '';
                                 });
                                 const groupCell = document.querySelector('[data-empty-cell="1"]') as HTMLElement;
                                 if (groupCell) groupCell.focus();
                                 showToast(`${updatedResult.length} player(s) in ladder`);
                               }
                               return;
                             }
                            if (e.key === "Enter") {
                              e.preventDefault();
                              const nextCol = colIndex + 1;
                              const nextCell = document.querySelector(`[data-empty-cell="${nextCol}"]`) as HTMLElement;
                              if (nextCell) {
                                nextCell.focus();
                              }
                            } else if (e.key === "Tab") {
                              e.preventDefault();
                              const targetCol = e.shiftKey ? colIndex - 1 : colIndex + 1;
                              const targetCell = document.querySelector(`[data-empty-cell="${targetCol}"]`) as HTMLElement;
                              if (targetCell) {
                                targetCell.focus();
                              }
                            } else if (e.key === "Escape") {
                              e.preventDefault();
                              e.currentTarget.blur();
                            }
                          }}
                         onBlur={(e) => {
                           if (!isEditable || !e.target.textContent) return;

                           console.debug('[EMPTY ROW] onBlur triggered, field:', field, 'value:', e.target.textContent);
                           console.debug('[EMPTY ROW] current emptyPlayerRowRef:', JSON.stringify(emptyPlayerRowRef.current));
                           console.debug('[EMPTY ROW] current players count:', players.length);

                           const value = (e.target.textContent || "").replace(/\n/g, "");
                          
                          // Build updated state using ref to get latest values across all fields
                          const currentValues = { ...emptyPlayerRowRef.current };
                          const updated = { ...currentValues, [field]: value };
                          
                          let result: typeof emptyPlayerRow = { ...updated };
                          if (field === "rating" || field === "nRating" || field === "num_games" || field === "attendance") {
                            const numVal = parseInt(value) || 0;
                            result = { ...result, [field]: numVal };
                          }
                          
                          console.debug('[EMPTY ROW] after update:', JSON.stringify(result));
                          
                       // When both firstName and lastName are filled, create player and reset row
                           if ((result.firstName || "").trim() && (result.lastName || "").trim()) {
                             console.debug('[EMPTY ROW] Both names filled - creating player');
                             const gameData = result as typeof emptyPlayerRow & { rank?: number };
                           const newPlayer: PlayerData = {
                                rank: 0,
                                nRating: Math.abs(result.nRating || 1),
                                trophyEligible: true,
                                gameResults: result.gameResults,
                               group: gameData.group,
                               lastName: gameData.lastName,
                               firstName: gameData.firstName,
                               rating: gameData.rating,
                               grade: gameData.grade,
                               num_games: gameData.num_games,
                               attendance: gameData.attendance,
                               phone: gameData.phone,
                               info: gameData.info,
                               school: gameData.school,
                               room: gameData.room,
                             };

                          let updatedResult: PlayerData[] = [];
                             console.debug('[DEBUG ONBLUR] players.length=', players.length, 'ranks:', players.map(p => p.rank).join(','));
                             console.debug('[DEBUG ONBLUR] newPlayer:', newPlayer.firstName, newPlayer.lastName);
                             setPlayers((prevPlayers) => {
                               console.debug('[DEBUG ONBLUR] prevPlayers.length=', prevPlayers.length, 'ranks:', prevPlayers.map(p => p.rank).join(','));
                               const newRank = findNextRank(prevPlayers, undefined, 'ONBLUR');
                               const rankedPlayer = { ...newPlayer, rank: newRank };
                               updatedResult = [...prevPlayers, rankedPlayer];
                               console.debug('[DEBUG ONBLUR] assigned rank=', newRank, 'total players=', updatedResult.length);
                                savePlayers(updatedResult, true).catch((err) => {
                                  console.error("Failed to save added player:", err);
                                  showToast("Save failed — added player may not persist", 4000);
                                });
                               return updatedResult;
                             });
                            
                         // Reset emptyPlayerRow state and ref (not enough for contentEditable cells - React
                           // skips updating their textContent after they've been made editable)
                           console.debug('[EMPTY ROW] Resetting empty player row');
                          const emptyReset = {
                              firstName: "",
                              lastName: "",
                              group: "",
                              rating: 0,
                              nRating: 0,
                              trophyEligible: true,
                              grade: "",
                             num_games: 0,
                             attendance: 0,
                             phone: "",
                             info: "",
                             school: "",
                             room: "",
                             gameResults: Array(31).fill(null),
                           } as typeof emptyPlayerRow;
                           setEmptyPlayerRow(emptyReset);
                           
                           // Also update the ref so subsequent blur handlers see clean state
                           emptyPlayerRowRef.current = emptyReset;
                           
                           // Clear all empty row cells directly in DOM (React doesn't update contentEditable textContent)
                           document.querySelectorAll('[data-empty-cell]').forEach((cell) => {
                             cell.textContent = '';
                           });
                           console.debug('[EMPTY ROW] Cleared all empty row cells in DOM');
                           
                           // Move focus to group field of the new empty row
                           const groupCell = document.querySelector('[data-empty-cell="1"]') as HTMLElement;
                           if (groupCell) {
                             groupCell.focus();
                             console.debug('[EMPTY ROW] Focused group cell for next player entry');
                           }
                           
                           return; // Skip setEmptyPlayerRow update since we already called it above
                          }
                          
                          // Normal case: just update the empty row field
                          setEmptyPlayerRow(result);
                        }}
                        style={{
                          padding: getScaledPadding(zoomLevel, 0.5, 0.75),
                          borderBottom: "2px solid #3b82f6",
                          color: "#94a3b8",
                          fontStyle: "italic",
                          fontSize: "0.875rem",
                        }}
                      >
{field === "rank" ? (
                           <span style={{ color: "#3b82f6", fontWeight: 600 }}>
                             {players.reduce((max, p) => Math.max(max, p.rank || 0), 0) + 1}
                           </span>
                         ) : field === "rating" || field === "nRating" || field === "num_games" || field === "attendance" ? (
                          emptyPlayerRow[field as keyof typeof emptyPlayerRow]
                        ) : (
                          emptyPlayerRow[field as keyof typeof emptyPlayerRow] || ""
                        )}
                      </td>
                    );
                  })}
                {/* Game result columns */}
                {Array.from({ length: 31 }).map((_, roundIndex) => (
                  <td
                    key={`empty-round-${roundIndex}-${isAdmin}`}
                    data-empty-cell={14 + roundIndex}
                    contentEditable={true}
                    suppressContentEditableWarning={true}
                    onPaste={(e) => {
                      const text = e.clipboardData.getData('text');
                      const values = text.split('\n').filter(r => r.trim());
                      
                      if (values.length <= 1) {
                        return;
                      }
                      
                      e.preventDefault();
                      const newResults = [...emptyPlayerRow.gameResults];
                      for (let i = 0; i < values.length && (roundIndex + i) < 31; i++) {
                        newResults[roundIndex + i] = values[i].trim() || null;
                      }
                      setEmptyPlayerRow(prev => ({ ...prev, gameResults: newResults }));
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        const nextCol = 13 + roundIndex + 1;
                        const nextCell = document.querySelector(`[data-empty-cell="${nextCol}"]`) as HTMLElement;
                        if (nextCell) {
                          nextCell.focus();
                        }
                      } else if (e.key === "Escape") {
                        e.preventDefault();
                        e.currentTarget.blur();
                      }
                    }}
                    onBlur={(e) => {
                      const value = e.target.textContent || "";
                      setEmptyPlayerRow((prev) => {
                        const newResults = [...prev.gameResults];
                        newResults[roundIndex] = value.trim() || null;
                        return { ...prev, gameResults: newResults };
                      });
                    }}
                    style={{
                      padding: getScaledPadding(zoomLevel, 0.5, 0.75),
                      borderBottom: "2px solid #3b82f6",
                      textAlign: "center",
                      fontSize: getFontSize(zoomLevel),
                      cursor: "text",
                    }}
                  >
                    {emptyPlayerRow.gameResults[roundIndex] || "\u00A0"}
                  </td>
                ))}
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {(isRecalculating || isWalkthrough) && (() => {
        const cellInfo = isWalkthrough
          ? (() => {
              const cell = getNonBlankCells()[walkthroughIndex];
              return cell
                ? `rank=${cell.playerRank}, round=${cell.round + 1} (0-based: ${cell.round})`
                : `MISSING (index ${walkthroughIndex})`;
            })()
          : "recalculate";
        console.debug(`[WALKTHROUGH DEBUG] Showing cell #${walkthroughIndex + 1}/${isWalkthrough ? countNonBlankRounds() : walkthroughErrors.length} → ${cellInfo}`);
        return (
        <ErrorDialog
          key={`error-dialog-${isWalkthrough ? walkthroughIndex : "recalc"}`}
          error={isWalkthrough ? null : walkthroughErrors[walkthroughIndex]}
          players={players}
          mode={
            isWalkthrough
              ? "walkthrough"
              : isRecalculating
                ? "recalculate"
                : "error-correction"
          }
          entryCell={{
            playerRank: isWalkthrough
              ? getNonBlankCells()[walkthroughIndex]?.playerRank ||
                walkthroughIndex + 1
              : (isRecalculating
                  ? walkthroughErrors[walkthroughIndex]?.playerRank
                  : currentError?.playerRank) || 0,
            round: isWalkthrough
              ? (getNonBlankCells()[walkthroughIndex]?.round ??
                walkthroughIndex)
              : (isRecalculating
                  ? walkthroughErrors[walkthroughIndex]?.resultIndex
                  : currentError?.resultIndex) || 0,
          }}
          existingValue={
            isWalkthrough
              ? (() => {
                  const cell = getNonBlankCells()[walkthroughIndex];
                  const value = cell
                    ? (players.find((p) => p.rank === cell.playerRank)
                        ?.gameResults?.[cell.round] || "")
                    : "";
                  console.debug(`[WALKTHROUGH CELL] index=${walkthroughIndex}, cell=${cell ? `${cell.playerRank}:${cell.round}` : 'null'}, value="${value}"`);
                  return value;
                })()
              : isRecalculating && walkthroughErrors[walkthroughIndex]
                ? walkthroughErrors[
                    walkthroughIndex
                  ].originalString?.toUpperCase()
                : entryCell
                  ? players
                      .find((p) => p.rank === entryCell.playerRank)
                      ?.gameResults?.[entryCell.round]?.toUpperCase() || ""
                  : undefined
          }
          totalRounds={
            isWalkthrough
              ? countNonBlankRounds()
              : isRecalculating
                ? walkthroughErrors.length
                : countNonBlankRounds()
          }
          walkthroughErrors={isRecalculating ? walkthroughErrors : undefined}
          walkthroughIndex={
            isWalkthrough || isRecalculating ? walkthroughIndex : undefined
          }
          onWalkthroughNext={
            isWalkthrough || isRecalculating
              ? isWalkthrough
                ? handleWalkthroughNextForReview
                : handleWalkthroughNext
              : undefined
          }
          onWalkthroughPrev={
            isWalkthrough || isRecalculating
              ? isWalkthrough
                ? handleWalkthroughPrevForReview
                : handleWalkthroughPrev
              : undefined
          }
          onClose={() => {
            handleCorrectionCancel();
            setIsWalkthrough(false);
          }}
          onSubmit={handleCorrectionSubmit}
          onClearCell={clearCurrentCell}
          onUpdatePlayerData={handleUpdatePlayerData}
isAdmin={isAdmin}
           hasAdminKey={!!loadUserSettings().apiKey?.trim()}
onAddPlayer={(rank) => { setAddPlayerSuggestedRank(rank); setIsAddPlayerDialogOpen(true); }}
debugLevel={debugLevel}
                 testMode={testModeProp ?? false}
                 ladderName={projectName}
                 onTeleport={handleTeleport}
                 availableMiniGames={availableMiniGames}
                 isTeleporting={isTeleporting}
               />
          );
        })()}
  {entryCell &&
         !isRecalculating &&
         !isWalkthrough &&
         walkthroughErrors.length === 0 && (
           <ErrorDialog
             key={`${entryCell.playerRank}-${entryCell.round}`}
             error={null}
             players={players}
             mode={isEnterGamesMode ? "enter-games" : "game-entry"}
            entryCell={entryCell}
            existingValue={
              players.find((p) => p.rank === entryCell.playerRank)
                ?.gameResults?.[entryCell.round] || undefined
            }
            onClose={() => {
              if (isEnterGamesMode) {
                handleEnterGamesClose();
              } else {
                setEntryCell(null);
                setTempGameResult(null);
              }
            }}
            onSubmit={handleGameEntrySubmit}
onEnterRecalculateSave={handleEnterRecalculateSave}
             onClearCell={clearCurrentCell}
             isOverrideMode={isEnterGamesOverride}
             onToggleOverrideMode={() => setIsEnterGamesOverride(prev => !prev)}
            onUpdatePlayerData={handleUpdatePlayerData}
isAdmin={isAdmin}
             hasAdminKey={!!loadUserSettings().apiKey?.trim()}
onAddPlayer={(rank) => { setAddPlayerSuggestedRank(rank); setIsAddPlayerDialogOpen(true); }}
               onRandomResult={handleRandomResult}
debugLevel={debugLevel}
                 testMode={testModeProp ?? false}
                 ladderName={projectName}
                onTeleport={handleTeleport}
                availableMiniGames={availableMiniGames}
                isTeleporting={isTeleporting}
              />
           )}
        {currentError && (
        <div
          style={{
            position: "fixed",
            bottom: "1rem",
            right: "1rem",
            backgroundColor: "#f59e0b",
            color: "white",
            padding: "1rem",
            borderRadius: "0.5rem",
            zIndex: 999,
          }}
        >
          <button
            onClick={() => completeRatingCalculation()}
            style={{
              background: "white",
              color: "#f59e0b",
              border: "none",
              padding: "0.5rem 1rem",
              borderRadius: "0.25rem",
              cursor: "pointer",
              fontWeight: "600",
            }}
          >
            Continue with corrections
          </button>
        </div>
      )}

      {/* Add Player Dialog */}
      <AddPlayerDialog
        isOpen={isAddPlayerDialogOpen}
        onClose={() => { setIsAddPlayerDialogOpen(false); setAddPlayerSuggestedRank(undefined); }}
        onAdd={handleAddPlayerSubmit}
        currentPlayerCount={players.reduce((max, p) => Math.max(max, p.rank || 0), 0)}
        suggestedRank={addPlayerSuggestedRank}
      />

      {/* Bulk Paste Dialog */}
      {showBulkPasteDialog && (
        <BulkPasteDialog
          players={players}
          onClose={() => setShowBulkPasteDialog(false)}
          onApplyResults={handleApplyBulkResults}
        />
      )}

{/* Restore Backup Dialog */}
      {showRestoreBackupDialog && (
     <RestoreBackupDialog
          onClose={() => setShowRestoreBackupDialog(false)}
          onRestore={handleRestoreBackup}
          ladderFile={dataService.getMiniGameFile() || 'ladder.tab'}
        />
      )}

      {/* Quick API-key dialog (view/user/admin elevation) */}
      {showApiKeyDialog && (
        <ApiKeyDialog onClose={() => setShowApiKeyDialog(false)} />
      )}

      {/* Print Labels Dialog */}
      {showPrintLabelsDialog && (
        <PrintLabelsDialog
          onClose={() => setShowPrintLabelsDialog(false)}
          onPrint={handlePrintLabels}
          playerCount={players.filter(p => p.lastName && !p.group?.endsWith("x")).length}
          defaultLabelsPerPage={printLabelsDefault.labelsPerPage}
          isMiniGame={isMiniGameTitle(projectName)}
        />
      )}

      {/* Print Labels View (print-only) */}
      {printLabelsConfig && (
        <>
          <LabelsPrintView
            players={players}
            config={printLabelsConfig}
            ladderName={projectName || "Bughouse"}
            showRatings={true}
            showSchool={false}
          />
          <div
            style={{
              position: "fixed",
              top: "20px",
              right: "20px",
              zIndex: 10002,
              backgroundColor: "white",
              padding: "12px 16px",
              borderRadius: "8px",
              boxShadow: "0 4px 12px rgba(0,0,0,0.15)",
              display: "flex",
              alignItems: "center",
              gap: "12px",
              fontSize: "14px",
            }}
          >
            <span>Print preview — use browser print dialog (Ctrl+P)</span>
            <button
              onClick={handleClearPrintLabels}
              style={{
                padding: "6px 12px",
                borderRadius: "4px",
                border: "1px solid #d1d5db",
                backgroundColor: "#f3f4f6",
                cursor: "pointer",
                fontSize: "13px",
              }}
            >
              Done
            </button>
          </div>
        </>
      )}

      {/* Import Confirmation Dialog (Admin mode) */}
      {pendingImport && (
        <>
          {rankLoadErrors.length > 0 && (
            <div
              style={{
                position: "fixed",
                top: 0,
                left: 0,
                right: 0,
                bottom: 0,
                backgroundColor: "rgba(0, 0, 0, 0.5)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                zIndex: 999,
              }}
              onClick={() => setRankLoadErrors([])}
            >
              <div
                style={{
                  backgroundColor: "#fef2f2",
                  border: "2px solid #ef4444",
                  borderRadius: "0.5rem",
                  padding: "1.5rem",
                  maxWidth: "500px",
                  width: "90%",
                }}
                onClick={(e) => e.stopPropagation()}
              >
                <h2 style={{ fontSize: "1.125rem", fontWeight: "600", color: "#991b1b", marginBottom: "1rem" }}>
                  ⚠ Rank Errors Detected
                </h2>
                <ul style={{ margin: "0 0 1rem 1rem", fontSize: "0.875rem", color: "#7f1d1d" }}>
                  {rankLoadErrors.map((err, i) => (
                    <li key={i} style={{ marginBottom: "0.25rem" }}>{err}</li>
                  ))}
                </ul>
                <p style={{ fontSize: "0.75rem", color: "#991b1b", marginBottom: "1rem" }}>
                  Ranks were not modified. You may still accept the import.
                </p>
                <div style={{ display: "flex", justifyContent: "flex-end" }}>
                  <button
                    onClick={() => setRankLoadErrors([])}
                    style={{
                      padding: "0.5rem 1rem",
                      background: "#ef4444",
                      border: "none",
                      borderRadius: "0.25rem",
                      cursor: "pointer",
                      fontSize: "0.875rem",
                      color: "white",
                      fontWeight: "600",
                    }}
                  >
                    Dismiss & View Import
                  </button>
                </div>
              </div>
            </div>
          )}
          <PreviewDialog
            title="Confirm File Import"
            players={pendingImport.players}
            extraInfo={[
              { label: "File", value: pendingImport.filename },
              { label: "Players", value: pendingImport.playerCount },
              { label: "Rounds filled", value: pendingImport.totalRoundsFilled },
              { label: "Games played", value: `~${pendingImport.totalGamesPlayed}` },
            ]}
            cancelLabel="Decline"
            confirmLabel="Accept & Save to Server"
            onCancel={handleDeclineImport}
            onConfirm={handleConfirmImport}
          />
        </>
      )}

     {pendingRestore && (
        <PreviewDialog
          title="Confirm Backup Restore"
          players={pendingRestore.players}
          extraInfo={[
            { label: "Backup", value: pendingRestore.backupFilename },
            { label: "Players", value: pendingRestore.players.length },
          ]}
          cancelLabel="Cancel"
          confirmLabel="Restore & Save"
          onCancel={handleDeclineRestore}
          onConfirm={handleConfirmRestore}
        />
      )}

      {/* Delete Hidden Player Dialog */}
      {showDeleteHiddenDialog && hiddenPlayersToDelete.length > 0 && (
        <DeleteHiddenPlayerDialog
           isOpen={showDeleteHiddenDialog}
           onClose={handleDeleteCancel}
           onConfirm={handleDeleteConfirm}
           onSkip={handleDeleteSkip}
           onJumpTo={(idx) => setCurrentDeleteIndex(idx)}
           playersToDelete={hiddenPlayersToDelete}
           player={hiddenPlayersToDelete[currentDeleteIndex]}
           remainingCount={hiddenPlayersToDelete.length}
           processedCount={currentDeleteIndex + 1}
           currentIndex={currentDeleteIndex}
           deleteAllPlayers={deleteAllPlayers}
         />
      )}
      
      {/* Toast notification */}
      {toastMessage && (
        <div
          onClick={() => setToastMessage(null)}
          style={{
            position: 'fixed', bottom: '20px', right: '20px',
            backgroundColor: '#10b981', color: 'white',
            padding: '0.75rem 1.5rem', borderRadius: '0.5rem',
            zIndex: 9999, fontSize: '0.875rem', fontWeight: '600',
            boxShadow: '0 4px 6px rgba(0,0,0,0.1)',
            animation: 'fadeInOut 2s ease-in-out',
            cursor: 'pointer',
          }}
        >
          {toastMessage}
        </div>
      )}
      
      {/* CSS animation for retry spinner */}
      <style>{`
        @keyframes spin {
          from { transform: rotate(0deg); }
          to { transform: rotate(360deg); }
        }
        @keyframes fadeInOut {
          0% { opacity: 0; transform: translateY(10px); }
          10% { opacity: 1; transform: translateY(0); }
          90% { opacity: 1; transform: translateY(0); }
          100% { opacity: 0; transform: translateY(-10px); }
        }
      `}</style>
    </div>
    </>
  );
}
