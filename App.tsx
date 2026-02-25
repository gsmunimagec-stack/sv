import React, { useState, useCallback, useEffect } from 'react';
import { Camera, FileText, Loader2, AlertCircle, Key, ExternalLink, Settings, Check, CloudUpload, Lock, History, X, Trash2 } from 'lucide-react';
import { geminiService } from './services/geminiService';
import { saveVerificationReport, getSystemConfig, getRecentReports, deleteReport } from './services/firebase';
import { OrderItem, AppStatus, ScanLog, VerificationReport } from './types';
import ScanningInterface from './components/ScanningInterface';
import SummaryDashboard from './components/SummaryDashboard';
import AdminDashboard from './components/AdminDashboard';

function App() {
  const [status, setStatus] = useState<AppStatus>(AppStatus.UPLOAD);
  const [items, setItems] = useState<OrderItem[]>([]);
  const [orderNumber, setOrderNumber] = useState<string>('');
  const [clientName, setClientName] = useState<string>('');
  const [scanHistory, setScanHistory] = useState<ScanLog[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [currentReportId, setCurrentReportId] = useState<string | null>(null);
  const [initialStatus, setInitialStatus] = useState<'CONFORME' | 'NON_CONFORME' | null>(null);

  // API Key State
  const [firebaseApiKey, setFirebaseApiKey] = useState<string | null>(null);

  // Admin State
  const [showAdmin, setShowAdmin] = useState(false);
  const [showResumeList, setShowResumeList] = useState(false);
  const [showAllInHistory, setShowAllInHistory] = useState(true);
  const [recentReports, setRecentReports] = useState<VerificationReport[]>([]);
  const [isLoadingRecent, setIsLoadingRecent] = useState(false);
  const [pendingArticleId, setPendingArticleId] = useState<string | null>(null);

  // 1. Initial Load: Check Env, then Firebase, then AI Studio
  useEffect(() => {
    const initAuth = async () => {
      // 1. Check Env
      if (process.env.API_KEY) {
        return;
      }

      // 2. Check Firebase Settings
      try {
        const sysConfig = await getSystemConfig();
        if (sysConfig && sysConfig.geminiApiKey) {
          console.log("API Key found in Firebase Settings");
          setFirebaseApiKey(sysConfig.geminiApiKey);
          return;
        }
      } catch (e) {
        console.warn("Could not fetch system config", e);
      }
    };

    initAuth();
  }, []);

  // Called when Admin updates the key in the database
  const handleAdminConfigUpdate = (newKey: string) => {
    setFirebaseApiKey(newKey);
  };

  // File Upload Handler (Images & PDF)
  const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    const isImage = file.type.startsWith('image/');
    const isPDF = file.type === 'application/pdf';

    if (!isImage && !isPDF) {
      setErrorMsg("Seuls les fichiers images (Photos) ou PDF sont acceptés.");
      return;
    }

    setStatus(AppStatus.ANALYZING);
    setErrorMsg(null);

    try {
      let base64Data = '';
      let mimeType = file.type;

      if (isImage) {
        // Compress image before sending to Gemini
        const compressImage = (file: File): Promise<string> => {
          return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.readAsDataURL(file);
            reader.onload = (e) => {
              const img = new Image();
              img.src = e.target?.result as string;
              img.onload = () => {
                const canvas = document.createElement('canvas');
                const MAX_WIDTH = 1600;
                const MAX_HEIGHT = 1600;
                let width = img.width;
                let height = img.height;

                if (width > height) {
                  if (width > MAX_WIDTH) {
                    height *= MAX_WIDTH / width;
                    width = MAX_WIDTH;
                  }
                } else {
                  if (height > MAX_HEIGHT) {
                    width *= MAX_HEIGHT / height;
                    height = MAX_HEIGHT;
                  }
                }

                canvas.width = width;
                canvas.height = height;
                const ctx = canvas.getContext('2d');
                ctx?.drawImage(img, 0, 0, width, height);

                // Get base64 string (remove prefix)
                const dataUrl = canvas.toDataURL('image/jpeg', 0.8);
                resolve(dataUrl.split(',')[1]);
              };
              img.onerror = reject;
            };
            reader.onerror = reject;
          });
        };
        base64Data = await compressImage(file);
        mimeType = 'image/jpeg';
      } else {
        // Handle PDF
        const readAsBase64 = (file: File): Promise<string> => {
          return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.readAsDataURL(file);
            reader.onload = () => {
              const base64 = (reader.result as string).split(',')[1];
              resolve(base64);
            };
            reader.onerror = reject;
          });
        };
        base64Data = await readAsBase64(file);
      }

      try {
        // Priority: 1. Firebase Key, 2. Env/AIStudio
        const activeKey = firebaseApiKey || undefined;

        const result = await geminiService.parsePreparationOrder(base64Data, mimeType, activeKey);
        setItems(result.items);
        setOrderNumber(result.orderNumber || 'Inconnu');
        setClientName(result.clientName || 'Inconnu');
        setStatus(AppStatus.SCANNING);
      } catch (e: any) {
        const msg = e.message || "Erreur inconnue";
        console.error(e);

        if (msg.includes("API Key") || msg.includes("Requested entity was not found") || msg.includes("403") || msg.includes("401")) {
          setErrorMsg("Clé API manquante ou invalide. Cliquez sur le cadenas pour configurer.");
          setStatus(AppStatus.UPLOAD);
          return;
        }

        setErrorMsg(msg || "Erreur lors de l'analyse de l'image.");
        setStatus(AppStatus.UPLOAD);
      }
    } catch (e) {
      console.error(e);
      setErrorMsg("Une erreur est survenue lors du traitement de l'image.");
      setStatus(AppStatus.UPLOAD);
    }
  };

  const handleScan = useCallback((rawCode: string) => {
    const cleanCode = rawCode.toUpperCase().trim();
    const timestamp = Date.now();

    // 0. HANDLE PENDING SERIAL NUMBER (Two-Step Scan)
    if (pendingArticleId) {
      const matchedIndex = items.findIndex(i => i.id === pendingArticleId);
      if (matchedIndex !== -1) {
        const item = items[matchedIndex];

        // Check for global duplicate of SN
        const isDuplicate = items.some(i => i.scannedSerials.includes(cleanCode));
        if (isDuplicate) {
          setScanHistory(prev => [{
            id: `scan-${timestamp}`,
            code: cleanCode,
            timestamp,
            matchedItemId: null,
            isSurplus: false,
            isDuplicate: true
          }, ...prev]);
          return;
        }

        const newItems = [...items];
        newItems[matchedIndex] = {
          ...item,
          quantityScanned: item.quantityScanned + 1,
          scannedSerials: [...item.scannedSerials, cleanCode],
          lastScannedTimestamp: timestamp
        };
        setItems(newItems);
        setPendingArticleId(null); // Clear pending state

        setScanHistory(prev => [{
          id: `scan-${timestamp}`,
          code: cleanCode,
          timestamp,
          matchedItemId: item.id,
          isSurplus: item.quantityScanned + 1 > item.quantityRequested,
          isDuplicate: false
        }, ...prev]);
        return;
      }
      setPendingArticleId(null); // Reset if ID was invalid for some reason
    }

    // Helper: Generate variations of a reference string
    const generateSearchTokens = (ref: string): string[] => {
      const tokens = [ref.toUpperCase()];
      if (ref.includes('/')) {
        tokens.push(ref.toUpperCase().replace('/', '00')); // "J9/36" -> "J90036"
        tokens.push(ref.toUpperCase().replace('/', '0'));  // "M10A/15" -> "M10A015"
        tokens.push(ref.toUpperCase().replace('/', ''));   // "J9/36" -> "J936"
      }
      return tokens;
    };

    // 1. ADVANCED PARSING
    let articlePart = cleanCode;
    let snPart: string | null = null;

    // A. Comma format: M10A/15,12628146
    if (cleanCode.includes(',')) {
      const parts = cleanCode.split(',');
      articlePart = parts[0].trim();
      snPart = parts[1]?.trim();
    }
    // B. LB format: LB1005W95014S4OGB88000000005261002901
    else if (cleanCode.startsWith('LB')) {
      // Find where an item might match inside this long string
      const matchedItem = items.find(item => {
        const codesToMatch = [...item.suggestedCodes, item.description];
        return codesToMatch.some(code => {
          const tokens = generateSearchTokens(code);
          return tokens.some(token => cleanCode.includes(token));
        });
      });

      if (matchedItem) {
        const codesToMatch = [...matchedItem.suggestedCodes, matchedItem.description];
        let foundToken: string | null = null;
        for (const code of codesToMatch) {
          const tokens = generateSearchTokens(code);
          foundToken = tokens.find(t => cleanCode.includes(t)) || null;
          if (foundToken) break;
        }

        if (foundToken) {
          articlePart = foundToken;
          // SN is typically the last 10 characters in this format
          snPart = cleanCode.slice(-10);
        }
      }
    }

    // 2. GLOBAL DUPLICATE CHECK (Only if SN is present)
    if (snPart) {
      const isDuplicate = items.some(item => item.scannedSerials.includes(snPart!));
      if (isDuplicate) {
        setScanHistory(prev => [{
          id: `scan-${timestamp}`,
          code: snPart!,
          timestamp,
          matchedItemId: null,
          isSurplus: false,
          isDuplicate: true
        }, ...prev]);
        return;
      }
    }

    // 3. INTELLIGENT MATCHING LOGIC
    let matchedItemIndex = items.findIndex(item => {
      const codesToMatch = [...item.suggestedCodes, item.description];
      return codesToMatch.some(code => {
        const tokens = generateSearchTokens(code);
        // Match if articlePart matches exactly or is contained (for long strings)
        return tokens.some(token => articlePart.includes(token) || articlePart === token);
      });
    });

    // 4. UPDATE STATE
    if (matchedItemIndex !== -1) {
      const matchedItem = items[matchedItemIndex];

      if (snPart) {
        // Full scan completion (Both Article and SN known)
        const newItems = [...items];
        newItems[matchedItemIndex] = {
          ...matchedItem,
          quantityScanned: matchedItem.quantityScanned + 1,
          scannedSerials: [...matchedItem.scannedSerials, snPart],
          lastScannedTimestamp: timestamp
        };
        setItems(newItems);
        setPendingArticleId(null);

        setScanHistory(prev => [{
          id: `scan-${timestamp}`,
          code: snPart!,
          timestamp,
          matchedItemId: matchedItem.id,
          isSurplus: newItems[matchedItemIndex].quantityScanned > newItems[matchedItemIndex].quantityRequested,
          isDuplicate: false
        }, ...prev]);
      } else {
        // Two-step activation: Article found, but SN missing and required
        setPendingArticleId(matchedItem.id);
        setScanHistory(prev => [{
          id: `scan-art-${timestamp}`,
          code: articlePart,
          timestamp,
          matchedItemId: matchedItem.id,
          isSurplus: false,
          isDuplicate: false
        }, ...prev]);
      }
    } else {
      // Unknown item
      setScanHistory(prev => [{
        id: `scan-${timestamp}`,
        code: cleanCode,
        timestamp,
        matchedItemId: null,
        isSurplus: true,
        isDuplicate: false
      }, ...prev]);
    }
  }, [items, pendingArticleId]);

  const handleFinishScan = async () => {
    setIsSaving(true);

    // Calculate stats for the report
    let correct = 0, missing = 0, surplus = 0, partial = 0;
    const activeItems = items.filter(i => !i.isNemac);

    activeItems.forEach(i => {
      if (i.quantityScanned === i.quantityRequested) correct++;
      else if (i.quantityScanned === 0) missing++;
      else if (i.quantityScanned < i.quantityRequested) partial++;
      else surplus++;
    });

    const isCompliant = missing === 0 && partial === 0 && surplus === 0;

    const report: VerificationReport = {
      id: currentReportId || undefined,
      orderNumber: orderNumber || 'N/A',
      clientName: clientName || 'N/A',
      timestamp: Date.now(),
      items: items,
      status: isCompliant ? 'CONFORME' : 'NON_CONFORME',
      stats: { correct, missing, surplus, partial }
    };

    try {
      const savedId = await saveVerificationReport(report);
      if (savedId) setCurrentReportId(savedId);
      console.log("Rapport sauvegardé dans Firebase");
    } catch (e) {
      console.error("Erreur de sauvegarde Firebase", e);
    } finally {
      setIsSaving(false);
      setStatus(AppStatus.SUMMARY);
    }
  };

  const handleExitScan = () => {
    if (items.length > 0) {
      if (!confirm("Voulez-vous vraiment quitter le contrôle en cours ? Les données non enregistrées seront perdues.")) {
        return;
      }
    }
    setStatus(AppStatus.UPLOAD);
    setItems([]);
    setScanHistory([]);
    setOrderNumber('');
    setClientName('');
    setCurrentReportId(null);
    setErrorMsg(null);
  };

  const handleReset = () => {
    setStatus(AppStatus.UPLOAD);
    setItems([]);
    setScanHistory([]);
    setOrderNumber('');
    setClientName('');
    setCurrentReportId(null);
    setErrorMsg(null);
  };

  const handleBackToScan = () => {
    setStatus(AppStatus.SCANNING);
  };

  const toggleNemac = (itemId: string) => {
    setItems(prev => prev.map(item =>
      item.id === itemId ? { ...item, isNemac: !item.isNemac } : item
    ));
  };

  const toggleManualControl = (itemId: string) => {
    setItems(prev => prev.map(item => {
      if (item.id === itemId) {
        // Toggle logic
        const willBeManual = !item.isManuallyControlled;
        const newManualQty = willBeManual ? (item.quantityRequested - item.scannedSerials.length) : 0;

        return {
          ...item,
          isManuallyControlled: willBeManual,
          manualQuantity: newManualQty,
          // Total quantity is the sum of scanned serials and manual checks
          quantityScanned: item.scannedSerials.length + newManualQty
        };
      }
      return item;
    }));
  };

  const handleControlRemaining = () => {
    if (!confirm("Voulez-vous marquer tous les articles restants comme contrôlés ?")) return;

    setItems(prev => prev.map(item => {
      const remaining = item.quantityRequested - item.quantityScanned;
      if (remaining > 0) {
        const newManualQty = item.manualQuantity + remaining;
        return {
          ...item,
          isManuallyControlled: true,
          manualQuantity: newManualQty,
          quantityScanned: item.scannedSerials.length + newManualQty
        };
      }
      return item;
    }));
  };

  const handleSaveAndExit = async () => {
    setIsSaving(true);

    // Calculate stats for the report
    let correct = 0, missing = 0, surplus = 0, partial = 0;
    const activeItems = items.filter(i => !i.isNemac);

    activeItems.forEach(i => {
      if (i.quantityScanned === i.quantityRequested) correct++;
      else if (i.quantityScanned === 0) missing++;
      else if (i.quantityScanned < i.quantityRequested) partial++;
      else surplus++;
    });

    const isCompliant = missing === 0 && partial === 0 && surplus === 0;
    const currentStatus = isCompliant ? 'CONFORME' : 'NON_CONFORME';

    const report: VerificationReport = {
      id: currentReportId || undefined,
      orderNumber: orderNumber || 'N/A',
      clientName: clientName || 'N/A',
      timestamp: Date.now(),
      items: items,
      status: currentStatus,
      initialStatus: initialStatus || currentStatus, // Preserve if resumed, otherwise set current
      stats: { correct, missing, surplus, partial }
    };

    try {
      const savedId = await saveVerificationReport(report);
      if (savedId) setCurrentReportId(savedId);
      alert("Contrôle sauvegardé dans l'historique.");
      handleReset(); // Go back to home
    } catch (e) {
      console.error("Erreur de sauvegarde Firebase", e);
      alert("Erreur lors de la sauvegarde.");
    } finally {
      setIsSaving(false);
    }
  };

  const handleResumeReport = (report: VerificationReport) => {
    setItems(report.items);
    setOrderNumber(report.orderNumber);
    setClientName(report.clientName || '');
    setCurrentReportId(report.id || null);
    setInitialStatus(report.initialStatus || report.status);
    // Reconstruct scan history if possible, or just start fresh history for this session
    // For simplicity, we start fresh history but keep the item counts
    setScanHistory([]);
    setStatus(AppStatus.SCANNING);
    setShowResumeList(false);
  };

  const handleDeleteReport = async (e: React.MouseEvent, reportId: string) => {
    e.stopPropagation();
    if (!confirm("Supprimer ce contrôle définitivement ?")) return;

    try {
      await deleteReport(reportId);
      setRecentReports(prev => prev.filter(r => r.id !== reportId));
    } catch (e) {
      alert("Erreur lors de la suppression");
    }
  };

  const openResumeList = async () => {
    setIsLoadingRecent(true);
    setShowResumeList(true);
    try {
      const reports = await getRecentReports(50);
      setRecentReports(reports);
    } catch (e) {
      console.error(e);
    } finally {
      setIsLoadingRecent(false);
    }
  };

  const filteredReports = recentReports.filter(r => {
    if (showAllInHistory) return true;
    // Default filter: only incomplete (percent < 100)
    const total = r.items?.filter(i => !i.isNemac).length || 0;
    const correct = r.stats?.correct || 0;
    const percent = total > 0 ? Math.round((correct / total) * 100) : 0;
    return percent < 100;
  });

  // ADMIN VIEW
  if (showAdmin) {
    return (
      <AdminDashboard
        onClose={() => setShowAdmin(false)}
        onConfigUpdate={handleAdminConfigUpdate}
      />
    );
  }

  // Render Main App (Direct Access)
  return (
    <div className="h-screen flex flex-col font-sans text-warehouse-900">

      {/* View: Upload */}
      {status === AppStatus.UPLOAD && (
        <div className="flex-1 flex flex-col items-center justify-center bg-warehouse-50 p-6">
          <div className="w-full max-w-md bg-white rounded-2xl shadow-xl p-8 text-center border border-warehouse-200 relative">

            <div className="absolute top-4 right-4 flex gap-2">
              {/* Admin Button */}
              <button
                onClick={() => setShowAdmin(true)}
                className="p-2 text-warehouse-300 hover:text-brand-blue transition-colors rounded-full hover:bg-brand-blue/5"
                title="Administration"
              >
                <Lock className="w-5 h-5" />
              </button>
            </div>

            <div className="w-16 h-16 bg-brand-blue/10 text-brand-blue rounded-full flex items-center justify-center mx-auto mb-6">
              <Camera className="w-8 h-8" />
            </div>
            <h1 className="text-2xl font-bold mb-2 text-warehouse-800">LogiCheck AI</h1>
            <p className="text-warehouse-500 mb-8">
              Prenez en photo ou téléchargez le Bon de Préparation (Image ou PDF).
            </p>

            <div className="space-y-4">
              <label className="block w-full cursor-pointer group">
                <input
                  type="file"
                  accept="image/*,application/pdf"
                  capture="environment"
                  onChange={handleFileUpload}
                  className="hidden"
                />
                <div className="border-2 border-dashed border-warehouse-300 rounded-xl p-6 transition-colors group-hover:border-brand-blue group-hover:bg-brand-blue/5">
                  <div className="flex justify-center gap-4 mb-3">
                    <Camera className="w-10 h-10 text-warehouse-400 group-hover:text-brand-blue" />
                    <FileText className="w-10 h-10 text-warehouse-400 group-hover:text-brand-blue" />
                  </div>
                  <span className="text-sm font-semibold text-warehouse-600 group-hover:text-brand-blue">
                    Nouveau contrôle (Photo ou PDF)
                  </span>
                </div>
              </label>

              <button
                onClick={openResumeList}
                className="w-full flex items-center justify-center gap-3 p-4 border-2 border-warehouse-200 rounded-xl hover:border-brand-blue hover:bg-brand-blue/5 transition-all text-warehouse-700 font-semibold"
              >
                <History className="w-5 h-5 text-brand-blue" />
                Reprendre un scan
              </button>
            </div>

            {errorMsg && (
              <div className="mt-4 p-3 bg-red-50 text-red-600 text-sm rounded-lg flex flex-col items-center justify-center gap-2">
                <div className="flex items-center gap-2">
                  <AlertCircle className="w-4 h-4" />
                  <span>{errorMsg}</span>
                </div>
              </div>
            )}
          </div>

          <div className="mt-8 text-center text-xs text-warehouse-400">
            {firebaseApiKey ? (
              <span className="flex items-center justify-center gap-1 text-green-600">
                <Check className="w-3 h-3" /> Système connecté
              </span>
            ) : (
              <span className="text-orange-400">Mode Non-Configuré</span>
            )}
          </div>
        </div>
      )}

      {/* View: Analyzing */}
      {status === AppStatus.ANALYZING && (
        <div className="flex-1 flex flex-col items-center justify-center bg-warehouse-50">
          <div className="text-center">
            <Loader2 className="w-16 h-16 text-brand-blue animate-spin mx-auto mb-6" />
            <h2 className="text-xl font-bold text-warehouse-800">Analyse de la photo...</h2>
            <p className="text-warehouse-500 mt-2">L'IA Gemini identifie les articles à préparer.</p>
          </div>
        </div>
      )}

      {/* View: Scanning */}
      {status === AppStatus.SCANNING && (
        <>
          {isSaving && (
            <div className="absolute inset-0 bg-white/80 z-50 flex items-center justify-center backdrop-blur-sm">
              <div className="text-center">
                <CloudUpload className="w-12 h-12 text-brand-blue animate-bounce mx-auto mb-2" />
                <p className="font-bold text-warehouse-800">Sauvegarde en cours...</p>
              </div>
            </div>
          )}
          <ScanningInterface
            items={items}
            scanHistory={scanHistory}
            onScan={handleScan}
            onFinish={handleFinishScan}
            onBack={handleReset}
            onToggleNemac={toggleNemac}
            onToggleManual={toggleManualControl}
            onControlRemaining={handleControlRemaining}
            onSaveAndExit={handleSaveAndExit}
            orderNumber={orderNumber}
            clientName={clientName}
            pendingArticleId={pendingArticleId}
          />
        </>
      )}

      {/* View: Summary */}
      {status === AppStatus.SUMMARY && (
        <SummaryDashboard
          items={items}
          orderNumber={orderNumber}
          clientName={clientName}
          onReset={handleReset}
          onBackToScan={handleBackToScan}
        />
      )}

      {/* Resume List Modal */}
      {showResumeList && (
        <div className="fixed inset-0 bg-black/60 z-[60] flex items-center justify-center p-4 backdrop-blur-sm">
          <div className="bg-white w-full max-w-lg rounded-2xl shadow-2xl flex flex-col max-h-[80vh] overflow-hidden">
            <div className="p-4 border-b border-warehouse-100 flex justify-between items-center bg-warehouse-50">
              <h3 className="font-bold text-warehouse-800 flex items-center gap-2">
                <History className="w-5 h-5 text-brand-blue" />
                Reprendre un contrôle
              </h3>
              <div className="flex items-center gap-2">
                <button
                  onClick={openResumeList}
                  className="p-2 hover:bg-warehouse-200 rounded-full transition-colors text-warehouse-500"
                  title="Actualiser"
                >
                  <Loader2 className={`w-4 h-4 ${isLoadingRecent ? 'animate-spin' : ''}`} />
                </button>
                <button onClick={() => setShowResumeList(false)} className="p-2 hover:bg-warehouse-200 rounded-full transition-colors">
                  <X className="w-5 h-5 text-warehouse-400" />
                </button>
              </div>
            </div>

            <div className="p-3 bg-warehouse-50 border-b border-warehouse-100 flex justify-between items-center">
              <span className="text-xs font-medium text-warehouse-500">
                {showAllInHistory ? "Tout l'historique" : "Contrôles incomplets"}
              </span>
              <button
                onClick={() => setShowAllInHistory(!showAllInHistory)}
                className="text-xs text-brand-blue font-bold hover:underline"
              >
                {showAllInHistory ? "Voir incomplets" : "Voir tout"}
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-2">
              {isLoadingRecent ? (
                <div className="py-12 flex flex-col items-center gap-3">
                  <Loader2 className="w-8 h-8 text-brand-blue animate-spin" />
                  <p className="text-sm text-warehouse-400">Chargement de l'historique...</p>
                </div>
              ) : filteredReports.length === 0 ? (
                <div className="py-12 text-center px-6">
                  <div className="w-12 h-12 bg-warehouse-100 text-warehouse-400 rounded-full flex items-center justify-center mx-auto mb-4">
                    <History className="w-6 h-6" />
                  </div>
                  <p className="text-warehouse-600 font-medium mb-1">Aucun contrôle trouvé.</p>
                  <p className="text-xs text-warehouse-400 mb-4">
                    Utilisez le bouton <span className="font-bold">"Sauver"</span> pendant un scan pour enregistrer votre progression.
                  </p>
                  {!showAllInHistory && recentReports.length > 0 && (
                    <button
                      onClick={() => setShowAllInHistory(true)}
                      className="text-brand-blue text-sm font-bold hover:underline"
                    >
                      Voir les contrôles terminés ({recentReports.length})
                    </button>
                  )}
                </div>
              ) : (
                <div className="space-y-2">
                  {filteredReports.map((report) => {
                    const total = report.items?.filter(i => !i.isNemac).length || 0;
                    const correct = report.stats?.correct || 0;
                    const percent = total > 0 ? Math.round((correct / total) * 100) : 0;
                    const isDone = percent === 100;

                    return (
                      <div
                        key={report.id}
                        onClick={() => handleResumeReport(report)}
                        className={`w-full text-left p-4 rounded-xl border transition-all group cursor-pointer ${isDone ? 'bg-gray-50 border-gray-100 opacity-80' : 'border-warehouse-100 hover:border-brand-blue hover:bg-brand-blue/5'}`}
                      >
                        <div className="flex justify-between items-start mb-2">
                          <div className="flex-1">
                            <div className={`font-bold group-hover:text-brand-blue ${isDone ? 'text-warehouse-400' : 'text-warehouse-800'}`}>
                              {report.clientName || 'Client Inconnu'}
                            </div>
                            <div className="text-xs font-mono text-warehouse-400">Cmd: {report.orderNumber}</div>
                          </div>
                          <div className="flex flex-col items-end gap-2">
                            <div className="text-right">
                              <div className={`text-sm font-bold ${isDone ? 'text-green-600' : 'text-brand-blue'}`}>
                                {percent}% {isDone && '✓'}
                              </div>
                              <div className="text-[10px] text-warehouse-400">{new Date(report.timestamp).toLocaleDateString()}</div>
                            </div>
                            <button
                              onClick={(e) => handleDeleteReport(e, report.id!)}
                              className="p-1.5 text-warehouse-300 hover:text-red-500 hover:bg-red-50 rounded-lg transition-colors"
                              title="Supprimer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                        <div className="w-full h-1.5 bg-warehouse-100 rounded-full overflow-hidden">
                          <div
                            className={`h-full transition-all ${isDone ? 'bg-green-500' : 'bg-brand-blue'}`}
                            style={{ width: `${percent}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="p-4 border-t border-warehouse-100 text-center">
              <p className="text-xs text-warehouse-400">Seuls les contrôles non-conformes sont affichés.</p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;