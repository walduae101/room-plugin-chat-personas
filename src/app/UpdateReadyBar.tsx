import { useEffect, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { useRealtime, useRpc } from "@cloudroom-dev/plugin-sdk/app";
import { toast } from "sonner";
import type { rpcContract } from "../../server";

export const UPDATE_BAR_OWNER_KEY = "__ccCpUpdateBarOwner";

export type UpdateBarPayload = {
  checkedAt: number | null;
  plugins: Array<{
    id: string;
    fromVersion: string;
    toVersion: string;
    display: string;
  }>;
  setupPack: {
    fromVersion: string;
    toVersion: string;
    summary: string;
    repoUrl: string;
  } | null;
  applying: boolean;
  waitingApproval: boolean;
  lastError: string | null;
  dismissedKey: string | null;
  updateKey: string;
  hasUpdates: boolean;
  appliedSetupPackVersion: string;
};

function detectArabicUi(): boolean {
  if (typeof document === "undefined") return false;
  if (document.documentElement.dir === "rtl") return true;
  if (document.querySelector('[dir="rtl"].cc-shell')) return true;
  return false;
}

function summarizeUpdateLabel(status: UpdateBarPayload, ar: boolean): string {
  const parts: string[] = [];
  if (status.plugins.length > 0) {
    const first = status.plugins[0]!;
    const v = first.toVersion.startsWith("v")
      ? first.toVersion
      : `v${first.toVersion.slice(0, 12)}`;
    parts.push(
      status.plugins.length === 1
        ? `${first.id} ${v}`
        : `${first.id} ${v} +${status.plugins.length - 1}`,
    );
  }
  if (status.setupPack) {
    const pv = status.setupPack.toVersion.startsWith("v")
      ? status.setupPack.toVersion
      : `v${status.setupPack.toVersion}`;
    parts.push(ar ? `حزمة الإعداد ${pv}` : `Setup ${pv}`);
  }
  return parts.join(" · ");
}

export function UpdateReadyBar({
  previewStatus,
  forceArabic,
}: {
  previewStatus?: UpdateBarPayload;
  forceArabic?: boolean;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const [status, setStatus] = useState<UpdateBarPayload | null>(
    previewStatus ?? null,
  );
  const [busy, setBusy] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [ar, setAr] = useState<boolean>(forceArabic ?? detectArabicUi());

  useEffect(() => {
    if (previewStatus) return;
    const win = window as unknown as Record<string, unknown>;
    win[UPDATE_BAR_OWNER_KEY] = "chat-personas";
    return () => {
      if (win[UPDATE_BAR_OWNER_KEY] === "chat-personas") {
        delete win[UPDATE_BAR_OWNER_KEY];
      }
    };
  }, [previewStatus]);

  useEffect(() => {
    if (forceArabic !== undefined) {
      setAr(forceArabic);
      return;
    }
    const check = () => setAr(detectArabicUi());
    check();
    const obs = new MutationObserver(check);
    obs.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["dir", "lang"],
    });
    return () => obs.disconnect();
  }, [forceArabic]);

  useEffect(() => {
    if (previewStatus) return;
    let cancelled = false;
    rpc
      .call("getUpdateStatus", null)
      .then((res) => {
        if (!cancelled) setStatus(res);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [rpc, previewStatus]);

  useRealtime("updates-ready", (payload) => {
    if (previewStatus) return;
    if (payload && typeof payload === "object" && "hasUpdates" in payload) {
      setStatus(payload as UpdateBarPayload);
    }
  });

  if (
    !status ||
    !status.hasUpdates ||
    (status.dismissedKey && status.dismissedKey === status.updateKey)
  ) {
    return null;
  }

  const summary = summarizeUpdateLabel(status, ar);
  const applying = busy || status.applying;

  const handleApply = async () => {
    if (applying) return;
    setBusy(true);
    try {
      const res = await rpc.call("applyAvailableUpdates", {
        applyPlugins: true,
        applySetupSync: true,
      });
      setStatus(res.status);
      if (res.waitingApproval) {
        toast.info(
          ar
            ? "بانتظار موافقة التحديث في نافذة Cloudroom Desktop"
            : "Waiting for approval in Cloudroom Desktop",
        );
      } else if (res.ok) {
        toast.success(
          ar ? "تم التحديث بنجاح دون فقدان أي بيانات" : "Updated cleanly with all settings preserved",
        );
      } else {
        toast.warning(
          ar
            ? "اكتمل التحديث مع بعض الملاحظات — راجع التفاصيل"
            : "Update finished with notes — check details",
        );
      }
    } catch {
      toast.error(ar ? "تعذّر تطبيق التحديث" : "Could not apply update");
    } finally {
      setBusy(false);
    }
  };

  const handleDismiss = () => {
    void rpc
      .call("dismissUpdateBanner", { updateKey: status.updateKey })
      .then((res) => setStatus(res))
      .catch(() => {
        setStatus((prev) =>
          prev ? { ...prev, dismissedKey: prev.updateKey } : null,
        );
      });
  };

  return (
    <div
      className="cp-update-bar-host"
      role="region"
      aria-label={ar ? "إشعار تحديث جاهز" : "Update notification"}
      dir={ar ? "rtl" : "ltr"}
    >
      <div className="cp-update-pill">
        <span className="cp-update-dot" aria-hidden="true" />
        <Popover.Root open={detailsOpen} onOpenChange={setDetailsOpen}>
          <Popover.Trigger asChild>
            <button type="button" className="cp-update-text-btn">
              <span className="cp-update-title">
                {ar ? "يتوفر تحديث" : "Update ready"}
              </span>
              {summary ? (
                <>
                  <span className="cp-update-sep" aria-hidden="true">·</span>
                  <span className="cp-update-sub cp-ltr-num">{summary}</span>
                </>
              ) : null}
              <span className="cp-update-sep" aria-hidden="true">·</span>
              <span className="cp-update-note">
                {status.waitingApproval
                  ? ar
                    ? "بانتظار التأكيد في Cloudroom."
                    : "Waiting for approval in Cloudroom."
                  : ar
                    ? "تستمر الوكلاء الجارية تلقائياً."
                    : "Running agents resume automatically."}
              </span>
            </button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content
              className="cp-update-popover"
              sideOffset={8}
              collisionPadding={12}
              dir={ar ? "rtl" : "ltr"}
            >
              <div className="cp-update-pop-head">
                <strong>
                  {ar ? "التحديثات الجاهزة للتطبيق" : "Updates ready to apply"}
                </strong>
              </div>
              {status.plugins.length > 0 ? (
                <ul className="cp-update-list">
                  {status.plugins.map((p) => (
                    <li key={p.id}>
                      <span className="cp-update-item-id">{p.id}</span>
                      <span className="cp-update-item-ver cp-ltr-num">
                        {p.fromVersion.slice(0, 10)} → {p.toVersion.slice(0, 12)}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : null}
              {status.setupPack ? (
                <div className="cp-update-pack-box">
                  <span className="cp-update-item-id">
                    {ar ? "حزمة الإعداد الكامل" : "Exact Setup Pack"}{" "}
                    <span className="cp-ltr-num">
                      ({status.setupPack.fromVersion} → {status.setupPack.toVersion})
                    </span>
                  </span>
                  <span className="cp-update-pack-desc">
                    {status.setupPack.summary}
                  </span>
                </div>
              ) : null}
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>

        <button
          type="button"
          className="cp-update-cta"
          disabled={applying}
          onClick={() => void handleApply()}
        >
          {applying
            ? ar
              ? "جاري التحديث..."
              : "Updating..."
            : ar
              ? "تحديث الآن"
              : "Update now"}
        </button>

        <button
          type="button"
          className="cp-update-dismiss"
          aria-label={ar ? "إخفاء شريط التحديث مؤقتاً" : "Dismiss update banner"}
          onClick={handleDismiss}
        >
          ×
        </button>
      </div>
    </div>
  );
}
