"use client";

import ImageRatioPicker from "./ImageRatioPicker";
import { normalizeImageSizeSelection, imageSizeLabel } from "@/lib/custom-image-ratio";
import { mapImageSizeToModelOption } from "@/lib/image-model-capabilities";

import { useState, useEffect, useRef, useCallback } from "react";
import { useShallow } from "zustand/react/shallow";
import { formatTime, compressImageFile } from "./imageUtils";
import { lockPageScroll, unlockPageScroll } from "@/lib/scroll-lock";
import { apiJson, ApiError } from "@/lib/client-api";
import { createClientSessionLifecycle } from "@/lib/client-session-lifecycle";
import {
  POLISH_PROMPT_CREDIT_COST,
  parsePromptPolishResponse,
  promptPolishError,
} from "@/lib/prompt-polish";
import { useDeepRoastStore } from "@/lib/store";
import { DEFAULT_IMAGE_MODEL_CREDIT_COST, type EditStyle } from "@/types";
import type { ImageEditRequest } from "@/lib/image-edit-contract";
import type { ImageToImageDraft } from "@/lib/image-workspace";
import { buildImageEditRequest, type ImageEditUiState } from "./image-edit-ui";
import {
  commitImageEditPolish,
  createImageEditPolishState,
  restoreImageEditPolish,
  type ImageEditPolishState,
  withImageEditPolishUndo,
} from "@/lib/image-edit-polish";
import {
  getActiveEditPrompt,
  getCreationSettingsSummary,
} from "./creation-workbench-ui";
import {
  EDIT_STYLE_PRESETS,
  DEFAULT_EDIT_STYLE,
  friendlyStyleColor,
  friendlyStyleTexture,
  toEditStylePreset,
  type EditStylePreset,
} from "./editStyles";
import { hydrateImg2ImgDraft } from "./image-to-image-draft";
import { getImageModelLabel } from "./image-model-presentation";

interface Img2ImgPanelProps {
  desktop?: boolean;
  size: string;
  imageModel?: string;
  imageModels?: string[];
  onImageModelChange?: (model: string) => void;
  imageModelCosts?: Record<string, number>;
  isAdmin?: boolean;
  /** 可选比例列表（与文生图一致：1:1 / 9:16 / 16:9 等） */
  sizeOptions?: { value: string; label: string }[];
  generating: boolean;
  disabled?: boolean;
  /** 已有生成图的续作草稿；传入时会带入图生图本地表单 */
  draft?: ImageToImageDraft;
  onGenerate: (prompt: string, size: string) => void;
  /** 图生图：按结构化任务提交编辑 */
  onEditImage?: (request: ImageEditRequest, size: string) => void;
  /** 图生图批量：按结构化任务生成多个变体 */
  onEditImageBatch?: (
    request: ImageEditRequest,
    size: string,
    count: number,
  ) => void;
  onStopGenerate: () => void;
}

/** 单张参考图：preview 为原图（缩略图展示），base64 为压缩后提交数据 */
interface RefImage {
  preview: string;
  base64: string;
  sourceImageId?: string;
}

const MAX_REFS = 5;

export default function Img2ImgPanel({
  desktop = false,
  size,
  imageModel,
  imageModels = [],
  onImageModelChange,
  imageModelCosts,
  isAdmin = false,
  sizeOptions,
  generating,
  disabled = false,
  draft,
  onGenerate,
  onEditImage,
  onEditImageBatch,
  onStopGenerate,
}: Img2ImgPanelProps) {
  const [refs, setRefs] = useState<RefImage[]>([]);
  const [edit, setEdit] = useState("");
  const [editMode, setEditMode] =
    useState<ImageEditUiState["mode"]>("per-image");
  const [perImagePrompts, setPerImagePrompts] = useState<string[]>([]);
  const [targetIndex, setTargetIndex] = useState(0);
  const [referenceIndexes, setReferenceIndexes] = useState<number[]>([]);
  const [processing, setProcessing] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [polishing, setPolishing] = useState(false);
  const [polishError, setPolishError] = useState("");
  const [polishUndo, setPolishUndo] = useState<ImageEditPolishState["undo"]>(
    null,
  );
  const [error, setError] = useState("");
  const [elapsed, setElapsed] = useState(0);
  // 图生图独立比例（默认与父级一致，面板内可单独切换）
  const [editSize, setEditSize] = useState(size);
  // 批量数量（1 = 单张；2-5 = 批量变体）
  const [batchCount, setBatchCount] = useState(1);
  // 风格预设：默认不开启，用户自行选择
  const [styleId, setStyleId] = useState<string>("");
  const [styleColor, setStyleColor] = useState<string>("");
  const [styleTexture, setStyleTexture] = useState<string>("");
  // 风格列表：优先读数据库公开风格；加载失败时回落硬编码预设
  const [styles, setStyles] = useState<EditStylePreset[]>(EDIT_STYLE_PRESETS);
  const fileRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const polishRef = useRef(false);
  const [polishRequests] = useState(createClientSessionLifecycle);
  const { credits, setCredits, setWalletOpen } = useDeepRoastStore(
    useShallow((state) => ({
      credits: state.credits,
      setCredits: state.setCredits,
      setWalletOpen: state.setWalletOpen,
    })),
  );
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const genRef = useRef(false);
  const uploadEpochRef = useRef(0);
  const uploadReadersRef = useRef(new Set<FileReader>());
  const editorScrollLocked = useRef(false);
  const releaseEditorScroll = useCallback(() => {
    if (!editorScrollLocked.current) return;
    editorScrollLocked.current = false;
    unlockPageScroll();
  }, []);
  const lockEditorScroll = useCallback(() => {
    if (editorScrollLocked.current) return;
    editorScrollLocked.current = true;
    lockPageScroll();
  }, []);
  useEffect(() => releaseEditorScroll, [releaseEditorScroll]);

  useEffect(() => {
    polishRequests.activate();
    const unsubscribe = useDeepRoastStore.subscribe((state, previous) => {
      if (state.userSessionVersion === previous.userSessionVersion) return;
      polishRef.current = false;
      setPolishing(false);
      setPolishError("");
      setPolishUndo(null);
      polishRequests.invalidate();
    });
    return () => {
      unsubscribe();
      polishRequests.dispose();
    };
  }, [polishRequests]);

  const invalidateUploads = useCallback(() => {
    // Invalidate first: even an already-queued callback must not restore old assets.
    uploadEpochRef.current += 1;
    for (const reader of uploadReadersRef.current) {
      reader.onload = null;
      reader.onerror = null;
      if (reader.readyState === FileReader.LOADING) reader.abort();
    }
    uploadReadersRef.current.clear();
  }, []);

  useEffect(() => invalidateUploads, [invalidateUploads]);

  useEffect(() => {
    if (!draft) return;
    invalidateUploads();
    polishRequests.invalidate();
    polishRef.current = false;
    setPolishing(false);
    const next = hydrateImg2ImgDraft(draft);
    setRefs(next.refs);
    setEdit(next.edit);
    setPerImagePrompts(next.perImagePrompts);
    setEditMode(next.editMode);
    setTargetIndex(next.targetIndex);
    setReferenceIndexes(next.referenceIndexes);
    setEditSize(next.editSize);
    setBatchCount(next.batchCount);
    setStyleId(next.styleId);
    setStyleColor(next.styleColor);
    setStyleTexture(next.styleTexture);
    setError("");
    setProcessing(false);
    setAnalyzing(false);
    setPolishError("");
    setPolishUndo(null);
  }, [draft, invalidateUploads, polishRequests]);

  useEffect(() => {
    if (
      typeof window !== "undefined" &&
      process.env.NODE_ENV === "development" &&
      new URLSearchParams(window.location.search).get("preview") === "mobile"
    ) return;
    let cancelled = false;
    fetch("/api/public/styles")
      .then((res) => res.json())
      .then((data: { styles?: EditStyle[] }) => {
        if (cancelled) return;
        const rows = data.styles || [];
        if (rows.length > 0) setStyles(rows.map(toEditStylePreset));
      })
      .catch(() => {
        // 数据库不可用时沿用硬编码预设
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const activeStyle: EditStylePreset | undefined = styles.find(
    (s) => s.id === styleId,
  );
  const activeTaskCount = editMode === "reference" ? 1 : refs.length;
  const imageCostPerImage =
    imageModelCosts?.[imageModel || ""] ?? DEFAULT_IMAGE_MODEL_CREDIT_COST;
  const activeEditPrompt = getActiveEditPrompt(perImagePrompts, targetIndex);
  const currentPrompt =
    editMode === "per-image" && refs.length > 0 ? activeEditPrompt : edit;
  const isContinuation = typeof draft?.sourcePrompt === "string" && !!draft.refs[0] && refs.some((ref) => ref.preview === draft.refs[0].preview);
  const continuationNeedsInstruction = isContinuation && !(edit.trim() || (editMode === "per-image" && perImagePrompts.some((prompt) => prompt.trim())));
  const canAffordPolish = isAdmin || credits >= POLISH_PROMPT_CREDIT_COST;
  const hasPolishUndo =
    polishUndo?.ownerIndex === targetIndex &&
    polishUndo?.polished === currentPrompt;
  const effectiveEditSize = sizeOptions?.length
    ? normalizeImageSizeSelection(
        mapImageSizeToModelOption(editSize, imageModel || ""),
        imageModel || "",
        sizeOptions,
      )
    : editSize;
  const currentSizeLabel =
    sizeOptions?.find((option) => option.value === effectiveEditSize)?.label || imageSizeLabel(effectiveEditSize);
  const settingsSummary = getCreationSettingsSummary({
    styleLabel: activeStyle?.label,
    sizeLabel: currentSizeLabel,
    batchCount,
  });

  /** 编译最终编辑 prompt：风格前缀（填槽） + 用户描述 */
  function compileEditPrompt(description = edit): string {
    const userDesc = description.trim() || "生成这张图的变体";
    if (!activeStyle) return userDesc;
    let prefix = activeStyle.prefix;
    const color =
      styleColor || activeStyle.colors?.[0] || "fully saturated cobalt-blue";
    const texture =
      styleTexture || activeStyle.textures?.[0] || "risograph grain";
    prefix = prefix.replace("{color}", color).replace("{texture}", texture);
    return `${prefix}\n\n用户的修改要求：${userDesc}`;
  }

  useEffect(() => {
    if (processing) {
      timerRef.current = setInterval(() => setElapsed((s) => s + 1), 1000);
    } else if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [processing]);

  useEffect(() => {
    if (genRef.current && !generating) {
      invalidateUploads();
      genRef.current = false;
      setProcessing(false);
      setRefs([]);
      setEdit("");
      setPerImagePrompts([]);
      setEditMode("per-image");
      setTargetIndex(0);
      setReferenceIndexes([]);
    }
  }, [generating, invalidateUploads]);

  function handleSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;
    abortRef.current?.abort();
    setError("");
    setProcessing(false);
    setAnalyzing(false);
    // 新上传时重置风格色/纹理（保留风格选择）
    setStyleColor("");
    setStyleTexture("");

    const room = MAX_REFS - refs.length;
    if (room <= 0) {
      setError(`参考图最多 ${MAX_REFS} 张`);
      e.target.value = "";
      return;
    }
    const picked = files.slice(0, room);
    if (picked.length < files.length) {
      setError(
        `参考图最多 ${MAX_REFS} 张，已忽略多余的 ${files.length - picked.length} 张`,
      );
    }

    // Selections append within one asset epoch; only replacing/clearing invalidates it.
    const uploadEpoch = uploadEpochRef.current;
    const isCurrentUpload = () => uploadEpochRef.current === uploadEpoch;
    picked.forEach((file) => {
      const reader = new FileReader();
      uploadReadersRef.current.add(reader);
      reader.onload = () => {
        uploadReadersRef.current.delete(reader);
        if (!isCurrentUpload()) return;
        const preview = reader.result as string;
        // 压缩后用于编辑请求（避免大图撞 body 限制；预览用原图）
        compressImageFile(file, 1536, 0.9)
          .then((data) => {
            if (!isCurrentUpload()) return;
            setRefs((prev) => {
              if (!isCurrentUpload() || prev.length >= MAX_REFS) return prev;
              setPerImagePrompts((prompts) =>
                isCurrentUpload() ? [...prompts, ""] : prompts,
              );
              return [...prev, { preview, base64: data }];
            });
          })
          .catch(() => {
            if (isCurrentUpload()) setError("读取图片失败");
          });
      };
      reader.onerror = () => {
        uploadReadersRef.current.delete(reader);
        if (isCurrentUpload()) setError("读取图片失败");
      };
      reader.readAsDataURL(file);
    });
    e.target.value = "";
  }

  function removeRef(idx: number) {
    setPolishError("");
    setPolishUndo(null);
    setRefs((prev) => prev.filter((_, i) => i !== idx));
    setPerImagePrompts((prev) => prev.filter((_, i) => i !== idx));
    setReferenceIndexes((prev) =>
      prev
        .filter((index) => index !== idx)
        .map((index) => (index > idx ? index - 1 : index)),
    );
    setTargetIndex((prev) => {
      if (prev === idx) return Math.max(0, Math.min(prev, refs.length - 2));
      return prev > idx ? prev - 1 : prev;
    });
  }

  function toggleEditMode(mode: ImageEditUiState["mode"]) {
    setPolishError("");
    setPolishUndo(null);
    setEditMode(mode);
    if (mode === "reference") {
      setReferenceIndexes((prev) =>
        prev.filter(
          (index) => index >= 0 && index < refs.length && index !== targetIndex,
        ),
      );
    }
  }

  function toggleReference(index: number) {
    if (index === targetIndex) return;
    setReferenceIndexes((prev) =>
      prev.includes(index)
        ? prev.filter((item) => item !== index)
        : [...prev, index],
    );
  }

  function updateCurrentPrompt(value: string) {
    if (value !== currentPrompt) {
      setPolishUndo(null);
      setPolishError("");
    }
    if (editMode === "per-image" && refs.length > 0) {
      setPerImagePrompts((prev) => {
        const next = [...prev];
        next[targetIndex] = value;
        return next;
      });
      return;
    }
    setEdit(value);
  }

  async function handlePolishPrompt() {
    const original = currentPrompt.trim();
    if (!original || polishRef.current || processing) return;
    if (!canAffordPolish) {
      setPolishError("积分不足，润色需要 1 积分");
      setWalletOpen(true);
      return;
    }

    const request = polishRequests.start("polish");
    if (!request) return;
    const ownerIndex = targetIndex;
    polishRef.current = true;
    setPolishing(true);
    setPolishError("");
    try {
      const data = await apiJson<{ prompt?: string; model?: string }>(
        "/api/polish-prompt",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": crypto.randomUUID(),
          },
          body: JSON.stringify({ prompt: original }),
          signal: request.signal,
        },
      );
      if (!request.isCurrent()) return;
      const result = parsePromptPolishResponse(data);
      const polishState = createImageEditPolishState({
        // Never let a late response write into whichever image is selected now.
        mode: editMode === "per-image" && refs.length > 0 ? "per-image" : "reference",
        prompts: editMode === "per-image" && refs.length > 0 ? perImagePrompts : [],
        edit,
        targetIndex: ownerIndex,
      });
      const committed = commitImageEditPolish(
        polishState,
        { original, polished: result.prompt },
      );
      if (committed === polishState) {
        setPolishError("指令已修改，请重新润色");
        return;
      }
      if (editMode === "per-image" && refs.length > 0) {
        setPerImagePrompts(committed.prompts);
      } else if (editMode !== "per-image") {
        setEdit(committed.edit);
      } else {
        setPolishError("指令已切换，请重新润色");
        return;
      }
      setPolishUndo({ ...committed.undo!, ownerIndex });
      if (!isAdmin) {
        setCredits((current) =>
          Math.max(0, current - POLISH_PROMPT_CREDIT_COST),
        );
      }
    } catch (error: unknown) {
      if (!request.isCurrent()) return;
      setPolishError(promptPolishError(error));
      if (error instanceof ApiError && error.status === 402) {
        setWalletOpen(true);
      }
    } finally {
      if (request.isCurrent()) {
        polishRef.current = false;
        setPolishing(false);
      }
      request.finish();
    }
  }

  function restoreOriginalPrompt() {
    if (!polishUndo || !hasPolishUndo) return;
    const restored = restoreImageEditPolish(
      withImageEditPolishUndo({
        mode: editMode,
        prompts: perImagePrompts,
        edit,
        targetIndex,
      }, polishUndo),
      { edit, prompts: perImagePrompts },
    );
    setEdit(restored.edit);
    setPerImagePrompts(restored.prompts);
    setPolishUndo(null);
    setPolishError("");
  }

  async function handleGenerate() {
    if (disabled || refs.length === 0 || generating || polishing || continuationNeedsInstruction) return;
    setError("");
    setElapsed(0);
    setProcessing(true);
    setAnalyzing(false);

    if (onEditImage) {
      // 新链路：原图直传编辑（支持多张参考图；保留构图/主体，风格前缀 + 用户描述）
      // 标记已提交：等 generating 结束由 useEffect 清理面板
      genRef.current = true;
      // 注意：这里不 setProcessing(false)！让 processing 保持 true，
      // 禁用按钮直到父级 generating 接管（防重复点击生成多张）
      const imageData = refs.map((r) => r.base64 || r.preview);
      const uiState: ImageEditUiState =
        editMode === "reference"
          ? {
              mode: "reference",
              targetIndex,
              prompt: compileEditPrompt(),
              referenceIndexes,
            }
          : {
              mode: "per-image",
              prompts: perImagePrompts.map((prompt) =>
                prompt.trim() ? compileEditPrompt(prompt) : "",
              ),
            };
      const request = buildImageEditRequest(
        imageData,
        uiState,
        compileEditPrompt(),
        refs,
      );
      if (
        request.mode === "reference" &&
        request.referenceImages?.length === 0
      ) {
        setError("参考修改至少需要选择一张参考图");
        setProcessing(false);
        genRef.current = false;
        return;
      }
      if (batchCount > 1 && onEditImageBatch) {
        onEditImageBatch(request, effectiveEditSize, batchCount);
      } else {
        onEditImage(request, effectiveEditSize);
      }
      return;
    }

    // 兜底：无 onEditImage 时走旧反推链路（正常情况下不会到这里）
    const abort = new AbortController();
    abortRef.current = abort;
    try {
      const res = await fetch("/api/reverse-prompt", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          imageBase64: refs[0].base64 || refs[0].preview,
          editDescription: edit.trim() || "生成这张图的变体",
        }),
        signal: abort.signal,
      });
      if (!res.ok) {
        const err = await res.json();
        setError(err.error || "分析失败");
        setProcessing(false);
        return;
      }
      const data = await res.json();
      onGenerate(data.prompt, effectiveEditSize);
      setProcessing(false);
    } catch (err: unknown) {
      if (err instanceof Error && err.name === "AbortError") {
        setError("已停止");
      } else {
        setError("网络错误");
      }
      setProcessing(false);
    }
  }

  function handleStop() {
    if (analyzing) {
      abortRef.current?.abort();
    } else {
      onStopGenerate();
    }
    setProcessing(false);
    setAnalyzing(false);
  }

  function clearAll() {
    invalidateUploads();
    abortRef.current?.abort();
    setRefs([]);
    setEdit("");
    setPerImagePrompts([]);
    setEditMode("per-image");
    setTargetIndex(0);
    setReferenceIndexes([]);
    setError("");
    setPolishError("");
    setPolishUndo(null);
    setProcessing(false);
    setAnalyzing(false);
  }

  return (
    <div className="img2img-workbench">
      <div className="img2img-workbench__heading">
        <div>
          <span className="ui-kicker">图生图</span>
          <p className="img2img-workbench__subtitle">
            上传素材，选择目标后描述修改
          </p>
        </div>
        <span className="img2img-workbench__count">
          {refs.length}/{MAX_REFS}
        </span>
      </div>

      {disabled ? (
        <p className="creation-status creation-status--warning">
          生图功能暂时关闭
        </p>
      ) : null}

      <input
        ref={fileRef}
        data-image-edit-upload
        type="file"
        accept="image/*"
        multiple
        onChange={handleSelect}
        className="hidden"
      />

      <section
        className="img2img-assets creation-step-card img2img-mobile-step img2img-mobile-assets"
        aria-labelledby="img2img-assets-title"
      >
        <div className="img2img-assets__toolbar">
          <div className="creation-step-card__heading">
            <span className="creation-step-card__number" aria-hidden="true">
              01
            </span>
            <div>
              <h2
                id="img2img-assets-title"
                className="creation-step-card__title"
              >
                参考素材
              </h2>
              <p className="creation-step-card__description">
                上传图片，选择目标后描述修改
              </p>
            </div>
            <span className="img2img-assets__count">
              {refs.length} / {MAX_REFS}
            </span>
          </div>
          {refs.length > 0 ? (
            <button
              type="button"
              onClick={clearAll}
              disabled={processing || polishing}
              className="creation-link"
            >
              清空全部
            </button>
          ) : null}
        </div>

        <div className="img2img-assets__rail">
          {refs.map((ref, idx) => {
            const selected =
              editMode === "reference"
                ? targetIndex === idx || referenceIndexes.includes(idx)
                : targetIndex === idx;
            const role =
              editMode === "reference"
                ? targetIndex === idx
                  ? "目标图"
                  : referenceIndexes.includes(idx)
                    ? "参考图"
                    : "选择"
                : targetIndex === idx
                  ? "当前编辑"
                  : "图片 " + (idx + 1);

            return (
              <div
                key={idx}
                className={"img2img-asset " + (selected ? "is-selected" : "")}
              >
                <button
                  type="button"
                  className="img2img-asset__preview"
                  onClick={() => {
                    setTargetIndex(idx);
                    if (editMode === "reference") {
                      setReferenceIndexes((prev) =>
                        prev.filter((index) => index !== idx),
                      );
                    }
                  }}
                  disabled={processing || polishing}
                  aria-label={"选择图片 " + (idx + 1)}
                  aria-pressed={selected}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={ref.preview || ref.base64}
                    alt={"参考图 " + (idx + 1)}
                    className="img2img-asset__image"
                  />
                  <span className="img2img-asset__index">{idx + 1}</span>
                  <span className="img2img-asset__role">{role}</span>
                </button>
                <button
                  type="button"
                  onClick={() => removeRef(idx)}
                  disabled={processing || polishing}
                  className="img2img-asset__remove"
                  title="删除此图"
                  aria-label={"删除参考图 " + (idx + 1)}
                >
                  ×
                </button>
                {editMode === "reference" && targetIndex !== idx ? (
                  <button
                    type="button"
                    onClick={() => toggleReference(idx)}
                    disabled={processing || polishing}
                    className="img2img-asset__reference-toggle"
                  >
                    {referenceIndexes.includes(idx) ? "取消参考" : "设为参考"}
                  </button>
                ) : null}
              </div>
            );
          })}

          {refs.length < MAX_REFS ? (
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              disabled={disabled || processing || polishing || generating}
              className="img2img-add-card"
            >
              <span className="img2img-add-card__icon">+</span>
              <span>{refs.length > 0 ? "继续添加" : "添加参考图"}</span>
            </button>
          ) : null}
        </div>

        <p className="img2img-assets__hint">
          {refs.length === 0
            ? "最多上传 5 张图片，可分别修改或指定一张参考修改"
            : editMode === "reference"
              ? "点击图片设为目标，再将其他图片设为参考"
              : "点击图片切换当前编辑对象"}
        </p>
      </section>

      {refs.length > 0 ? (
        <section
          className="img2img-task creation-task-card img2img-mobile-step img2img-mobile-task"
          aria-label="图生图任务"
        >
          <div className="creation-step-card__heading">
            <span className="creation-step-card__number" aria-hidden="true">
              02
            </span>
            <div>
              <h2 className="creation-step-card__title">修改任务</h2>
              <p className="creation-step-card__description">
                选择分别修改，或让一张图参考另一张图
              </p>
            </div>
          </div>
          <div className="img2img-task__header">
            <div
              className="creation-segmented"
              role="tablist"
              aria-label="处理方式"
            >
              {(
                [
                  ["per-image", "分别修改"],
                  ["reference", "参考修改"],
                ] as const
              ).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  role="tab"
                  aria-selected={editMode === mode}
                  onClick={() => toggleEditMode(mode)}
                  disabled={processing || polishing}
                  className={editMode === mode ? "is-active" : ""}
                >
                  {label}
                </button>
              ))}
            </div>
            <span className="img2img-task__mode-copy">
              {editMode === "reference"
                ? "一张目标图 + 多张参考图"
                : "逐张编辑"}
            </span>
          </div>

          {editMode === "per-image" ? (
            <label className="img2img-current-editor">
              <span className="creation-section-label">当前编辑</span>
              <select
                value={targetIndex}
                onChange={(event) => setTargetIndex(Number(event.target.value))}
                disabled={processing || polishing}
                className="img2img-current-editor__select"
              >
                {refs.map((_, idx) => (
                  <option key={idx} value={idx}>
                    图片 {idx + 1}
                  </option>
                ))}
              </select>
              <span className="img2img-current-editor__count">
                {activeEditPrompt.trim() ? "已填写专属指令" : "使用公共要求"}
              </span>
            </label>
          ) : (
            <div className="img2img-role-summary">
              <span className="creation-section-label">编辑关系</span>
              <span>目标图：图片 {targetIndex + 1}</span>
              <span>参考图：{referenceIndexes.length} 张</span>
            </div>
          )}

          <div className="creation-composer">
            <span className="creation-section-label">
              {editMode === "reference"
                ? "描述参考修改"
                : "图片 " + (targetIndex + 1) + " 的修改指令"}
            </span>
            <textarea
              value={currentPrompt}
              onChange={(event) => updateCurrentPrompt(event.target.value)}
              onFocus={lockEditorScroll}
              onBlur={releaseEditorScroll}
              placeholder={
                editMode === "reference"
                  ? "描述你想要的修改…"
                  : "例如：把背景改成海边日落，保留主体不变…"
              }
              rows={4}
              maxLength={12000}
              disabled={processing || polishing}
              className="creation-composer__input"
            />
            <div className="creation-composer__tools">
              {hasPolishUndo ? (
                <button
                  type="button"
                  className="creation-polish-undo"
                  disabled={processing || polishing}
                  onClick={restoreOriginalPrompt}
                >
                  已润色 · 恢复原文
                </button>
              ) : null}
              {polishError && !polishing ? (
                <span className="creation-polish-error" role="alert">
                  {polishError}
                </span>
              ) : null}
              <span className="creation-composer__counter">
                {currentPrompt.length} / 12000
              </span>
              <button
                type="button"
                className="creation-polish-trigger"
                aria-busy={polishing}
                disabled={
                  disabled || processing || polishing || !currentPrompt.trim()
                }
                onClick={handlePolishPrompt}
              >
                <span
                  className="creation-polish-trigger__spark"
                  aria-hidden="true"
                >
                  ✦
                </span>
                {polishing ? "润色中…" : "润色修改指令"}
                <span className="creation-polish-trigger__cost">
                  {isAdmin ? "免费" : `${POLISH_PROMPT_CREDIT_COST} 积分`}
                </span>
              </button>
            </div>
          </div>

          {draft?.sourcePrompt && draft.refs[0] && refs.some((ref) => ref.preview === draft.refs[0].preview) ? (
            <details className="img2img-source-prompt">
              <summary>查看原作品提示词</summary>
              <p>{draft.sourcePrompt}</p>
            </details>
          ) : null}

          {editMode === "per-image" ? (
            <details className="img2img-shared-prompt">
              <summary>所有图片的共同要求（可选）</summary>
              <textarea
                value={edit}
                onChange={(event) => setEdit(event.target.value)}
                onFocus={lockEditorScroll}
                onBlur={releaseEditorScroll}
                placeholder="例如：整体保持原构图，只统一色调…"
                rows={2}
                maxLength={12000}
                disabled={processing || polishing}
                className="img2img-shared-prompt__input"
              />
            </details>
          ) : null}
        </section>
      ) : (
        <label className="creation-composer creation-composer--empty">
          <span className="creation-section-label">修改要求</span>
          <textarea
            value={edit}
            onChange={(event) => setEdit(event.target.value)}
            onFocus={lockEditorScroll}
            onBlur={releaseEditorScroll}
            placeholder="上传参考图后，描述你想要的修改…"
            rows={4}
            maxLength={12000}
            disabled={processing || polishing}
            className="creation-composer__input"
          />
          <span className="creation-composer__counter">
            {edit.length} / 12000
          </span>
        </label>
      )}

      <details className="creation-settings creation-step-card" open={desktop || undefined}>
        <summary>
          <span className="creation-step-card__summary">
            <span className="creation-step-card__number" aria-hidden="true">
              {refs.length > 0 ? "03" : "02"}
            </span>
            <span>
              <span className="creation-settings__title">更多设置</span>
              <span className="creation-step-card__description">
                {imageModel ? `模型：${getImageModelLabel(imageModel)}` : "风格、比例与生成数量"}
              </span>
            </span>
          </span>
          <span className="creation-settings__summary">
            {settingsSummary.length > 0
              ? settingsSummary.join(" · ")
              : "风格、比例、数量"}
          </span>
        </summary>
        <div className="creation-settings__body">
          {onImageModelChange && imageModels.length > 0 ? (
            <fieldset className="creation-setting-group creation-model-setting">
              <legend className="creation-section-label">生图模型</legend>
              <div className="creation-model-options" role="group" aria-label="选择生图模型">
                {imageModels.map((id) => {
                  const selected = id === imageModel;
                  const label = getImageModelLabel(id);
                  return (
                    <button
                      key={id}
                      type="button"
                      className="creation-model-option"
                      aria-label={label}
                      aria-pressed={selected}
                      disabled={processing || generating || disabled}
                      onClick={() => {
                        setEditSize((prev) => mapImageSizeToModelOption(prev, id));
                        onImageModelChange(id);
                      }}
                    >
                      <span className="creation-model-option__text">
                        <strong>{label}</strong>
                        <small>{id}</small>
                      </span>
                      <span className="creation-model-option__indicator" aria-hidden="true">
                        {selected ? "✓" : ""}
                      </span>
                    </button>
                  );
                })}
              </div>
            </fieldset>
          ) : null}
          <section className="creation-setting-group">
            <div className="creation-setting-group__header">
              <span className="creation-section-label">风格</span>
              <button
                type="button"
                onClick={() =>
                  setStyleId(styleId === "" ? DEFAULT_EDIT_STYLE : "")
                }
                disabled={processing}
                className="creation-link"
              >
                {styleId === "" ? "开启风格" : "不使用风格"}
              </button>
            </div>
            <div className="creation-chip-list">
              {styles.map((style) => (
                <button
                  key={style.id}
                  type="button"
                  onClick={() => setStyleId(style.id)}
                  disabled={processing}
                  className={
                    styleId === style.id
                      ? "creation-chip is-selected"
                      : "creation-chip"
                  }
                >
                  {style.label}
                </button>
              ))}
            </div>

            {activeStyle?.colors ? (
              <div className="creation-setting-options">
                <span className="creation-setting-options__label">主色</span>
                {activeStyle.colors.map((color) => (
                  <button
                    key={color}
                    type="button"
                    onClick={() => setStyleColor(color)}
                    disabled={processing}
                    className={
                      styleColor === color ||
                      (!styleColor && color === activeStyle.colors?.[0])
                        ? "creation-chip is-selected"
                        : "creation-chip"
                    }
                  >
                    {friendlyStyleColor(color)}
                  </button>
                ))}
              </div>
            ) : null}

            {activeStyle?.textures ? (
              <div className="creation-setting-options">
                <span className="creation-setting-options__label">纹理</span>
                {activeStyle.textures.map((texture) => (
                  <button
                    key={texture}
                    type="button"
                    onClick={() => setStyleTexture(texture)}
                    disabled={processing}
                    className={
                      styleTexture === texture ||
                      (!styleTexture && texture === activeStyle.textures?.[0])
                        ? "creation-chip is-selected"
                        : "creation-chip"
                    }
                  >
                    {friendlyStyleTexture(texture)}
                  </button>
                ))}
              </div>
            ) : null}
          </section>

          {sizeOptions && sizeOptions.length > 0 ? (
            <section className="creation-setting-group">
              <span className="creation-section-label">比例</span>
              <ImageRatioPicker size={effectiveEditSize} model={imageModel} options={sizeOptions}
                disabled={processing || generating || disabled} onChange={setEditSize} />
            </section>
          ) : null}

          <section className="creation-setting-group">
            <span className="creation-section-label">生成数量</span>
            <div className="creation-chip-list">
              {[1, 2, 3, 4, 5].map((count) => (
                <button
                  key={count}
                  type="button"
                  onClick={() => setBatchCount(count)}
                  disabled={processing}
                  className={
                    batchCount === count
                      ? "creation-chip is-selected"
                      : "creation-chip"
                  }
                >
                  {count} 张
                </button>
              ))}
            </div>
            <p className="creation-setting-hint">
              {batchCount > 1
                ? "共 " +
                  batchCount * activeTaskCount * imageCostPerImage +
                  " 积分"
                : editMode === "reference"
                  ? "参考模式每张 " + imageCostPerImage + " 积分"
                  : "预计 " + activeTaskCount * imageCostPerImage + " 积分"}
            </p>
          </section>
        </div>
      </details>

      <div className="img2img-action">
        {!processing ? (
          <div className="img2img-action-summary" aria-label="图生图费用">
            <span>本次 {batchCount * activeTaskCount} 张</span>
            <span>
              {isAdmin ? (
                "管理员免费"
              ) : (
                <>
                  预计{" "}
                  <strong>
                    {batchCount * activeTaskCount * imageCostPerImage}
                  </strong>{" "}
                  积分
                </>
              )}
            </span>
          </div>
        ) : null}
        {processing ? (
          <>
            <span className="img2img-action__progress" aria-hidden="true">
              <span />
              <span />
              <span />
            </span>
            <span className="img2img-action__status">
              {analyzing ? "正在分析图片… " : "正在生成图片… "}
              {formatTime(elapsed)}
            </span>
            <button
              type="button"
              onClick={handleStop}
              className="ui-button ui-button--danger"
            >
              停止生成
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={handleGenerate}
            disabled={
              disabled ||
              refs.length === 0 ||
              generating ||
              processing ||
              polishing ||
              continuationNeedsInstruction
            }
            className="ui-button ui-button--primary"
          >
            生成图片
          </button>
        )}
      </div>

      {error ? (
        <p className="creation-status creation-status--error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
