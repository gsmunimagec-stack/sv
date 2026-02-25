export enum AppStatus {
  UPLOAD = 'UPLOAD',
  ANALYZING = 'ANALYZING',
  SCANNING = 'SCANNING',
  SUMMARY = 'SUMMARY',
}

export enum ItemStatus {
  PENDING = 'PENDING',
  OK = 'OK',
  PARTIAL = 'PARTIAL',
  EXCESS = 'EXCESS',
  MISSING = 'MISSING',
}

export interface OrderItem {
  id: string;
  description: string; // The full description from PDF
  suggestedCodes: string[]; // AI extracted potential keywords/codes (e.g. "W8A")
  quantityRequested: number;
  quantityScanned: number;
  manualQuantity: number; // Items checked manually without barcodes
  scannedSerials: string[]; // List of unique raw codes (Serial Numbers) scanned for this item
  lastScannedTimestamp?: number;
  isNemac?: boolean; // Item is in another warehouse
  isManuallyControlled?: boolean; // Item was manually marked as OK (no barcode)
}

export interface ScanLog {
  id: string;
  code: string;
  timestamp: number;
  matchedItemId?: string | null; // Null if it was a surplus/unknown item
  isSurplus: boolean;
  isDuplicate?: boolean; // True if this exact SN was already scanned
}

export interface ParsedOrder {
  items: OrderItem[];
  orderNumber?: string;
  clientName?: string;
}

// Data structure to save in Firestore
export interface VerificationReport {
  id?: string; // Firestore ID
  orderNumber: string;
  clientName?: string;
  timestamp: number;
  items: OrderItem[];
  status: 'CONFORME' | 'NON_CONFORME';
  initialStatus?: 'CONFORME' | 'NON_CONFORME'; // Original quality during first save
  stats: {
    correct: number;
    missing: number;
    surplus: number;
    partial: number;
  };
  blNumber?: string;
  createdAt?: any;
}

export interface SystemConfig {
  geminiApiKey: string;
  targetLinesPerHour?: number; // Target productivity goal
  updatedAt: number;
}

declare global {
  interface AIStudio {
    hasSelectedApiKey: () => Promise<boolean>;
    openSelectKey: () => Promise<void>;
  }

  interface Window {
    aistudio?: AIStudio;
  }
}