import type { BrowserRuntimeIssue } from "../../contracts/httpTransport";
import type {
  EditorInspectorDraft,
  EditorWorkingProjectCompositionProjection,
} from "../../state/browserState";
import type {
  EffectDropGesture,
  EffectDropOutcome,
} from "../../contracts/editor";
import type {
  ProjectCompositionConsistencyAggregate,
  TimelineClipEntity,
  VisualEffectParameters,
  VisualEffectStackEntryEntity,
  CanvasRgbColor,
} from "../../types/domain";
import { VisualEffectKind } from "../../types/domain";
import type { CompositionAuthoringController } from "./composition-authoring-controller";
import type { CompositionPreviewController } from "./composition-preview-controller";
import type { EditorCompositionState } from "../../state/editor/editor-composition-state";
import type { EditorUiState } from "../../state/editor/editor-ui-state";
import type { InspectorDraftState } from "../../state/editor/inspector-draft-state";

type EffectCapableClip = Extract<
  TimelineClipEntity,
  { kind: "video" | "image" | "caption" }
>;

type EffectInspectorDraft = Extract<EditorInspectorDraft, { kind: "effect" }>;

type EffectClipResolution =
  | {
      projection: EditorWorkingProjectCompositionProjection;
      clip: EffectCapableClip;
    }
  | { issue: BrowserRuntimeIssue };

type EffectTargetResolution =
  | {
      projection: EditorWorkingProjectCompositionProjection;
      clip: EffectCapableClip;
      entry: VisualEffectStackEntryEntity;
    }
  | { issue: BrowserRuntimeIssue };

type ValueParse<T> = { valid: true; value: T } | { valid: false };

type EffectCommitOutcome =
  | {
      accepted: true;
      projection: EditorWorkingProjectCompositionProjection;
      composition: ProjectCompositionConsistencyAggregate;
      compositionVersion: number;
    }
  | { accepted: false; issue: BrowserRuntimeIssue };

function makeIssue(code: string, message: string): BrowserRuntimeIssue {
  return { code, message };
}

function isColor(value: unknown): value is CanvasRgbColor {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const red = Reflect.get(value, "red");
  const green = Reflect.get(value, "green");
  const blue = Reflect.get(value, "blue");

  return (
    typeof red === "number" &&
    Number.isInteger(red) &&
    red >= 0 &&
    red <= 255 &&
    typeof green === "number" &&
    Number.isInteger(green) &&
    green >= 0 &&
    green <= 255 &&
    typeof blue === "number" &&
    Number.isInteger(blue) &&
    blue >= 0 &&
    blue <= 255
  );
}

function parseNumber(value: unknown): ValueParse<number> {
  let numberValue: number;

  if (typeof value === "number") {
    numberValue = value;
  } else if (typeof value === "string" && value.trim().length > 0) {
    numberValue = Number(value);
  } else {
    return { valid: false };
  }

  return Number.isFinite(numberValue)
    ? { valid: true, value: numberValue }
    : { valid: false };
}

function parseColor(value: unknown): ValueParse<CanvasRgbColor> {
  return isColor(value)
    ? { valid: true, value: { ...value } }
    : { valid: false };
}

function hasOwn(value: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function readDraftNumber(
  parameters: Partial<VisualEffectParameters>,
  key: string,
  fallback: number,
): ValueParse<number> {
  if (!hasOwn(parameters, key)) {
    return { valid: true, value: fallback };
  }

  return parseNumber(Reflect.get(parameters, key));
}

function readDraftColor(
  parameters: Partial<VisualEffectParameters>,
  key: string,
  fallback: CanvasRgbColor,
): ValueParse<CanvasRgbColor> {
  if (!hasOwn(parameters, key)) {
    return { valid: true, value: { ...fallback } };
  }

  return parseColor(Reflect.get(parameters, key));
}

function sameEffectParameters(
  left: VisualEffectParameters,
  right: VisualEffectParameters,
): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function isMatchingEffectDraft(
  draft: EditorInspectorDraft | null,
  projectId: string,
  clipId: string,
  effectEntryId: string,
): draft is EffectInspectorDraft {
  return (
    draft !== null &&
    draft.kind === "effect" &&
    draft.projectId === projectId &&
    draft.clipId === clipId &&
    draft.effectEntryId === effectEntryId
  );
}

function supportsEffect(
  clip: EffectCapableClip,
  effectKind: VisualEffectKind,
): boolean {
  return visualEffectAvailability(clip, effectKind).available;
}

export function visualEffectAvailability(
  clip: TimelineClipEntity,
  effectKind: VisualEffectKind,
): { available: true } | { available: false; explanation: string } {
  if (clip.kind === "audio") {
    return {
      available: false,
      explanation:
        "Visual effects can be added only to video, image, or caption clips.",
    };
  }

  if (
    clip.kind === "caption" &&
    (effectKind === VisualEffectKind.GaussianBlur ||
      effectKind === VisualEffectKind.Pixelate ||
      effectKind === VisualEffectKind.ChromaKey)
  ) {
    return {
      available: false,
      explanation: "This effect is not supported for caption clips.",
    };
  }

  return { available: true };
}

function effectParameterFields(kind: VisualEffectKind): readonly string[] {
  switch (kind) {
    case VisualEffectKind.Brightness:
    case VisualEffectKind.Contrast:
    case VisualEffectKind.Saturation:
    case VisualEffectKind.Grayscale:
    case VisualEffectKind.Sepia:
      return ["kind", "amountPercent"];
    case VisualEffectKind.HueShift:
      return ["kind", "degrees"];
    case VisualEffectKind.Exposure:
      return ["kind", "stops"];
    case VisualEffectKind.Gamma:
      return ["kind", "gamma"];
    case VisualEffectKind.GaussianBlur:
      return ["kind", "radiusPixels"];
    case VisualEffectKind.Sharpen:
    case VisualEffectKind.Vignette:
      return ["kind", "strengthPercent"];
    case VisualEffectKind.Pixelate:
      return ["kind", "blockSizePixels"];
    case VisualEffectKind.ChromaKey:
      return ["kind", "keyColor", "tolerancePercent"];
  }
}

function mergeDraftParameters(
  committed: VisualEffectParameters,
  draft: Partial<VisualEffectParameters>,
): ValueParse<VisualEffectParameters> {
  if (draft.kind !== undefined && draft.kind !== committed.kind) {
    return { valid: false };
  }

  const allowedFields = effectParameterFields(committed.kind);
  if (Object.keys(draft).some((field) => !allowedFields.includes(field))) {
    return { valid: false };
  }

  switch (committed.kind) {
    case VisualEffectKind.Brightness: {
      const amountPercent = readDraftNumber(
        draft,
        "amountPercent",
        committed.amountPercent,
      );
      return amountPercent.valid
        ? {
            valid: true,
            value: { kind: committed.kind, amountPercent: amountPercent.value },
          }
        : { valid: false };
    }
    case VisualEffectKind.Contrast: {
      const amountPercent = readDraftNumber(
        draft,
        "amountPercent",
        committed.amountPercent,
      );
      return amountPercent.valid
        ? {
            valid: true,
            value: { kind: committed.kind, amountPercent: amountPercent.value },
          }
        : { valid: false };
    }
    case VisualEffectKind.Saturation: {
      const amountPercent = readDraftNumber(
        draft,
        "amountPercent",
        committed.amountPercent,
      );
      return amountPercent.valid
        ? {
            valid: true,
            value: { kind: committed.kind, amountPercent: amountPercent.value },
          }
        : { valid: false };
    }
    case VisualEffectKind.HueShift: {
      const degrees = readDraftNumber(draft, "degrees", committed.degrees);
      return degrees.valid
        ? { valid: true, value: { kind: committed.kind, degrees: degrees.value } }
        : { valid: false };
    }
    case VisualEffectKind.Exposure: {
      const stops = readDraftNumber(draft, "stops", committed.stops);
      return stops.valid
        ? { valid: true, value: { kind: committed.kind, stops: stops.value } }
        : { valid: false };
    }
    case VisualEffectKind.Gamma: {
      const gamma = readDraftNumber(draft, "gamma", committed.gamma);
      return gamma.valid
        ? { valid: true, value: { kind: committed.kind, gamma: gamma.value } }
        : { valid: false };
    }
    case VisualEffectKind.Grayscale: {
      const amountPercent = readDraftNumber(
        draft,
        "amountPercent",
        committed.amountPercent,
      );
      return amountPercent.valid
        ? {
            valid: true,
            value: { kind: committed.kind, amountPercent: amountPercent.value },
          }
        : { valid: false };
    }
    case VisualEffectKind.Sepia: {
      const amountPercent = readDraftNumber(
        draft,
        "amountPercent",
        committed.amountPercent,
      );
      return amountPercent.valid
        ? {
            valid: true,
            value: { kind: committed.kind, amountPercent: amountPercent.value },
          }
        : { valid: false };
    }
    case VisualEffectKind.GaussianBlur: {
      const radiusPixels = readDraftNumber(
        draft,
        "radiusPixels",
        committed.radiusPixels,
      );
      return radiusPixels.valid
        ? {
            valid: true,
            value: { kind: committed.kind, radiusPixels: radiusPixels.value },
          }
        : { valid: false };
    }
    case VisualEffectKind.Sharpen: {
      const strengthPercent = readDraftNumber(
        draft,
        "strengthPercent",
        committed.strengthPercent,
      );
      return strengthPercent.valid
        ? {
            valid: true,
            value: { kind: committed.kind, strengthPercent: strengthPercent.value },
          }
        : { valid: false };
    }
    case VisualEffectKind.Vignette: {
      const strengthPercent = readDraftNumber(
        draft,
        "strengthPercent",
        committed.strengthPercent,
      );
      return strengthPercent.valid
        ? {
            valid: true,
            value: { kind: committed.kind, strengthPercent: strengthPercent.value },
          }
        : { valid: false };
    }
    case VisualEffectKind.Pixelate: {
      const blockSizePixels = readDraftNumber(
        draft,
        "blockSizePixels",
        committed.blockSizePixels,
      );
      return blockSizePixels.valid
        ? {
            valid: true,
            value: { kind: committed.kind, blockSizePixels: blockSizePixels.value },
          }
        : { valid: false };
    }
    case VisualEffectKind.ChromaKey: {
      const keyColor = readDraftColor(draft, "keyColor", committed.keyColor);
      const tolerancePercent = readDraftNumber(
        draft,
        "tolerancePercent",
        committed.tolerancePercent,
      );
      return keyColor.valid && tolerancePercent.valid
        ? {
            valid: true,
            value: {
              kind: committed.kind,
              keyColor: keyColor.value,
              tolerancePercent: tolerancePercent.value,
            },
          }
        : { valid: false };
    }
  }
}

function validateEffectParameters(
  parameters: VisualEffectParameters,
): BrowserRuntimeIssue | undefined {
  const rangeIssue = (
    value: number,
    minimum: number,
    maximum: number,
    label: string,
  ): BrowserRuntimeIssue | undefined =>
    Number.isFinite(value) && value >= minimum && value <= maximum
      ? undefined
      : makeIssue(
          "effect_parameter_out_of_range",
          `${label} must be between ${minimum} and ${maximum}.`,
        );

  switch (parameters.kind) {
    case VisualEffectKind.Brightness:
      return rangeIssue(
        parameters.amountPercent,
        -100,
        100,
        "Brightness",
      );
    case VisualEffectKind.Contrast:
      return rangeIssue(parameters.amountPercent, 0, 200, "Contrast");
    case VisualEffectKind.Saturation:
      return rangeIssue(parameters.amountPercent, 0, 200, "Saturation");
    case VisualEffectKind.HueShift:
      return rangeIssue(parameters.degrees, -180, 180, "Hue shift");
    case VisualEffectKind.Exposure:
      return rangeIssue(parameters.stops, -2, 2, "Exposure");
    case VisualEffectKind.Gamma:
      return rangeIssue(parameters.gamma, 0.5, 2, "Gamma");
    case VisualEffectKind.Grayscale:
      return rangeIssue(parameters.amountPercent, 0, 100, "Grayscale");
    case VisualEffectKind.Sepia:
      return rangeIssue(parameters.amountPercent, 0, 100, "Sepia");
    case VisualEffectKind.GaussianBlur:
      return rangeIssue(parameters.radiusPixels, 0, 20, "Gaussian blur radius");
    case VisualEffectKind.Sharpen:
      return rangeIssue(parameters.strengthPercent, 0, 100, "Sharpen strength");
    case VisualEffectKind.Vignette:
      return rangeIssue(parameters.strengthPercent, 0, 100, "Vignette strength");
    case VisualEffectKind.Pixelate:
      return rangeIssue(parameters.blockSizePixels, 2, 32, "Pixelate block size");
    case VisualEffectKind.ChromaKey:
      if (!isColor(parameters.keyColor)) {
        return makeIssue(
          "effect_key_color_invalid",
          "Chroma-key color channels must be integers from 0 to 255.",
        );
      }
      return rangeIssue(
        parameters.tolerancePercent,
        0,
        100,
        "Chroma-key tolerance",
      );
  }
}

function defaultEffectParameters(
  kind: VisualEffectKind,
): VisualEffectParameters {
  switch (kind) {
    case VisualEffectKind.Brightness:
      return { kind, amountPercent: 0 };
    case VisualEffectKind.Contrast:
      return { kind, amountPercent: 100 };
    case VisualEffectKind.Saturation:
      return { kind, amountPercent: 100 };
    case VisualEffectKind.HueShift:
      return { kind, degrees: 0 };
    case VisualEffectKind.Exposure:
      return { kind, stops: 0 };
    case VisualEffectKind.Gamma:
      return { kind, gamma: 1 };
    case VisualEffectKind.Grayscale:
      return { kind, amountPercent: 0 };
    case VisualEffectKind.Sepia:
      return { kind, amountPercent: 0 };
    case VisualEffectKind.GaussianBlur:
      return { kind, radiusPixels: 0 };
    case VisualEffectKind.Sharpen:
      return { kind, strengthPercent: 0 };
    case VisualEffectKind.Vignette:
      return { kind, strengthPercent: 0 };
    case VisualEffectKind.Pixelate:
      return { kind, blockSizePixels: 2 };
    case VisualEffectKind.ChromaKey:
      return {
        kind,
        keyColor: { red: 0, green: 0, blue: 0 },
        tolerancePercent: 0,
      };
  }
}

function updateEffectParameter(
  parameters: VisualEffectParameters,
  parameter: string,
  value: unknown,
): ValueParse<VisualEffectParameters> {
  const numberValue = (): ValueParse<number> => parseNumber(value);

  switch (parameters.kind) {
    case VisualEffectKind.Brightness:
    case VisualEffectKind.Contrast:
    case VisualEffectKind.Saturation:
    case VisualEffectKind.Grayscale:
    case VisualEffectKind.Sepia: {
      if (parameter !== "amountPercent") {
        return { valid: false };
      }
      const parsed = numberValue();
      return parsed.valid
        ? {
            valid: true,
            value: { kind: parameters.kind, amountPercent: parsed.value },
          }
        : { valid: false };
    }
    case VisualEffectKind.HueShift: {
      if (parameter !== "degrees") {
        return { valid: false };
      }
      const parsed = numberValue();
      return parsed.valid
        ? { valid: true, value: { kind: parameters.kind, degrees: parsed.value } }
        : { valid: false };
    }
    case VisualEffectKind.Exposure: {
      if (parameter !== "stops") {
        return { valid: false };
      }
      const parsed = numberValue();
      return parsed.valid
        ? { valid: true, value: { kind: parameters.kind, stops: parsed.value } }
        : { valid: false };
    }
    case VisualEffectKind.Gamma: {
      if (parameter !== "gamma") {
        return { valid: false };
      }
      const parsed = numberValue();
      return parsed.valid
        ? { valid: true, value: { kind: parameters.kind, gamma: parsed.value } }
        : { valid: false };
    }
    case VisualEffectKind.GaussianBlur: {
      if (parameter !== "radiusPixels") {
        return { valid: false };
      }
      const parsed = numberValue();
      return parsed.valid
        ? {
            valid: true,
            value: { kind: parameters.kind, radiusPixels: parsed.value },
          }
        : { valid: false };
    }
    case VisualEffectKind.Sharpen:
    case VisualEffectKind.Vignette: {
      if (parameter !== "strengthPercent") {
        return { valid: false };
      }
      const parsed = numberValue();
      return parsed.valid
        ? {
            valid: true,
            value: { kind: parameters.kind, strengthPercent: parsed.value },
          }
        : { valid: false };
    }
    case VisualEffectKind.Pixelate: {
      if (parameter !== "blockSizePixels") {
        return { valid: false };
      }
      const parsed = numberValue();
      return parsed.valid
        ? {
            valid: true,
            value: { kind: parameters.kind, blockSizePixels: parsed.value },
          }
        : { valid: false };
    }
    case VisualEffectKind.ChromaKey: {
      if (parameter === "tolerancePercent") {
        const parsed = numberValue();
        return parsed.valid
          ? {
              valid: true,
              value: {
                kind: parameters.kind,
                keyColor: { ...parameters.keyColor },
                tolerancePercent: parsed.value,
              },
            }
          : { valid: false };
      }

      if (parameter === "keyColor") {
        const parsed = parseColor(value);
        return parsed.valid
          ? {
              valid: true,
              value: {
                kind: parameters.kind,
                keyColor: parsed.value,
                tolerancePercent: parameters.tolerancePercent,
              },
            }
          : { valid: false };
      }

      if (
        parameter === "keyColor.red" ||
        parameter === "keyColor.green" ||
        parameter === "keyColor.blue"
      ) {
        const parsed = numberValue();
        if (
          !parsed.valid ||
          !Number.isInteger(parsed.value) ||
          parsed.value < 0 ||
          parsed.value > 255
        ) {
          return { valid: false };
        }

        const keyColor =
          parameter === "keyColor.red"
            ? { ...parameters.keyColor, red: parsed.value }
            : parameter === "keyColor.green"
              ? { ...parameters.keyColor, green: parsed.value }
              : { ...parameters.keyColor, blue: parsed.value };

        return {
          valid: true,
          value: {
            kind: parameters.kind,
            keyColor,
            tolerancePercent: parameters.tolerancePercent,
          },
        };
      }

      return { valid: false };
    }
  }
}

export class EffectStackController {
  constructor(
    private readonly compositionAuthoringController: CompositionAuthoringController,
    private readonly compositionPreviewController: CompositionPreviewController,
    private readonly inspectorDraftState: InspectorDraftState,
    private readonly editorCompositionState: EditorCompositionState,
    private readonly editorUiState: EditorUiState,
  ) {}

  addEffect(input: {
    projectId: string;
    clipId: string;
    effectId: VisualEffectKind;
  }): {
    accepted: boolean;
    effectEntryId?: string;
    compositionVersion?: number;
    issue?: BrowserRuntimeIssue;
  } {
    // 
    const resolved = this.resolveEffectClip(input.projectId, input.clipId);
    if ("issue" in resolved) {
      return { accepted: false, issue: resolved.issue };
    }

    if (
      !Object.values(VisualEffectKind).some((kind) => kind === input.effectId)
    ) {
      return {
        accepted: false,
        issue: makeIssue("effect_kind_invalid", "Choose a supported visual effect."),
      };
    }

    const availability = visualEffectAvailability(
      resolved.clip,
      input.effectId,
    );
    if (!availability.available) {
      return {
        accepted: false,
        issue: makeIssue(
          "effect_clip_incompatible",
          availability.explanation,
        ),
      };
    }

    if (resolved.clip.effects.some((entry) => entry.parameters.kind === input.effectId)) {
      return {
        accepted: false,
        issue: makeIssue(
          "effect_already_applied",
          "Each visual effect can be added only once to a clip.",
        ),
      };
    }

    const entry: VisualEffectStackEntryEntity = {
      effectEntryId: globalThis.crypto.randomUUID(),
      parameters: defaultEffectParameters(input.effectId),
    };
    const composition = resolved.projection.workingComposition;
    const nextComposition: ProjectCompositionConsistencyAggregate = {
      ...composition,
      clips: composition.clips.map((clip) =>
        clip.clipId === input.clipId && clip.kind !== "audio"
          ? { ...clip, effects: [...clip.effects, entry] }
          : clip,
      ),
    };

    const committed = this.commitStackEdit(
      input.projectId,
      resolved.projection,
      nextComposition,
      input.clipId,
      "effect_add",
    );

    return committed.accepted
      ? {
          accepted: true,
          effectEntryId: entry.effectEntryId,
          compositionVersion: committed.compositionVersion,
        }
      : { accepted: false, issue: committed.issue };
  }

  addEffectToClip(input: {
    projectId: string;
    clipId: string;
    effectId: VisualEffectKind;
    gesture: EffectDropGesture;
  }): EffectDropOutcome {
    if (
      input.gesture.gestureId.trim().length === 0 ||
      input.gesture.projectId !== input.projectId ||
      input.gesture.clipId !== input.clipId ||
      input.gesture.effectId !== input.effectId
    ) {
      return {
        accepted: false,
        issue: makeIssue(
          "effect_drop_gesture_mismatch",
          "The effect drop no longer matches its active gesture.",
        ),
      };
    }

    return this.addEffect({
      projectId: input.projectId,
      clipId: input.clipId,
      effectId: input.effectId,
    });
  }

  updateParameterDraft(input: {
    projectId: string;
    clipId: string;
    effectEntryId: string;
    parameter: string;
    value: unknown;
  }): { accepted: boolean; issue?: BrowserRuntimeIssue } {
    // 
    const resolved = this.resolveEffectTarget(
      input.projectId,
      input.clipId,
      input.effectEntryId,
    );
    if ("issue" in resolved) {
      return { accepted: false, issue: resolved.issue };
    }

    const existingDraft = this.matchingDraft(
      input.projectId,
      input.clipId,
      input.effectEntryId,
    );
    const baseParameters =
      existingDraft === null
        ? { valid: true as const, value: resolved.entry.parameters }
        : mergeDraftParameters(
            resolved.entry.parameters,
            existingDraft.parameters,
          );

    if (!baseParameters.valid) {
      const issue = makeIssue(
        "effect_draft_invalid",
        "The current effect draft does not match the selected effect.",
      );
      this.retainDraftIssue(
        input.projectId,
        input.clipId,
        input.effectEntryId,
        resolved.entry.parameters,
        input.parameter,
        issue,
      );
      return { accepted: false, issue };
    }

    const updatedParameters = updateEffectParameter(
      baseParameters.value,
      input.parameter,
      input.value,
    );
    if (!updatedParameters.valid) {
      const issue = makeIssue(
        "effect_parameter_invalid",
        `The value for ${input.parameter} is invalid or is not supported by this effect.`,
      );
      this.retainDraftIssue(
        input.projectId,
        input.clipId,
        input.effectEntryId,
        baseParameters.value,
        input.parameter,
        issue,
      );
      return { accepted: false, issue };
    }

    const validationIssue = validateEffectParameters(updatedParameters.value);
    if (validationIssue !== undefined) {
      const issue = makeIssue(
        validationIssue.code,
        `${input.parameter}: ${validationIssue.message}`,
      );
      this.retainDraftIssue(
        input.projectId,
        input.clipId,
        input.effectEntryId,
        baseParameters.value,
        input.parameter,
        issue,
      );
      return { accepted: false, issue };
    }

    const draft: EffectInspectorDraft = {
      kind: "effect",
      projectId: input.projectId,
      clipId: input.clipId,
      effectEntryId: input.effectEntryId,
      parameters: updatedParameters.value,
    };
    const inspectorProjection = this.inspectorDraftState.getProjection();
    const currentDraftParameters = mergeDraftParameters(
      resolved.entry.parameters,
      inspectorProjection.draft?.kind === "effect"
        ? inspectorProjection.draft.parameters
        : {},
    );
    const isSameDraft =
      isMatchingEffectDraft(
        inspectorProjection.draft,
        input.projectId,
        input.clipId,
        input.effectEntryId,
      ) &&
      sameEffectParameters(
        currentDraftParameters.valid
          ? currentDraftParameters.value
          : resolved.entry.parameters,
        updatedParameters.value,
      ) &&
      Object.keys(inspectorProjection.fieldErrors).length === 0;

    if (!isSameDraft) {
      this.inspectorDraftState.setInspectorDraft(draft);
    }

    const shouldPreview =
      !sameEffectParameters(updatedParameters.value, resolved.entry.parameters) ||
      existingDraft !== null;

    if (shouldPreview) {
      void this.compositionPreviewController
        .requestDraftSample(
          input.projectId,
          input.clipId,
          input.effectEntryId,
          updatedParameters.value,
        )
        .catch((error: unknown) => {
          this.compositionPreviewController.handlePresentationFailure(error);
        });
    }

    return { accepted: true };
  }

  discardEffectDraft(input: {
    projectId: string;
    clipId: string;
    effectEntryId: string;
  }): boolean {
    const draft = this.matchingDraft(
      input.projectId,
      input.clipId,
      input.effectEntryId,
    );
    if (draft === null) {
      return false;
    }

    this.inspectorDraftState.clearInspectorDraft(draft);
    const cursor = this.editorUiState.getCursor(input.projectId);
    if (cursor?.projectId === input.projectId) {
      this.compositionPreviewController.requestSample(
        input.projectId,
        cursor.playheadFrame,
        this.compositionPreviewController.getCompositionVersion(input.projectId),
      );
    }

    return true;
  }

  configureEffect(input: {
    projectId: string;
    clipId: string;
    effectEntryId: string;
    draft: VisualEffectParameters;
  }): {
    accepted: boolean;
    compositionVersion?: number;
    issue?: BrowserRuntimeIssue;
  } {
    // 
    const resolved = this.resolveEffectTarget(
      input.projectId,
      input.clipId,
      input.effectEntryId,
    );
    if ("issue" in resolved) {
      return { accepted: false, issue: resolved.issue };
    }

    if (
      input.draft.kind !== resolved.entry.parameters.kind ||
      !supportsEffect(resolved.clip, input.draft.kind)
    ) {
      return {
        accepted: false,
        issue: makeIssue(
          "effect_draft_incompatible",
          "The effect draft does not match the selected clip and effect.",
        ),
      };
    }

    const validationIssue = validateEffectParameters(input.draft);
    if (validationIssue !== undefined) {
      return { accepted: false, issue: validationIssue };
    }

    const composition = resolved.projection.workingComposition;
    const nextComposition: ProjectCompositionConsistencyAggregate = {
      ...composition,
      clips: composition.clips.map((clip) => {
        if (clip.clipId !== input.clipId || clip.kind === "audio") {
          return clip;
        }

        return {
          ...clip,
          effects: clip.effects.map((entry) =>
            entry.effectEntryId === input.effectEntryId
              ? { ...entry, parameters: input.draft }
              : entry,
          ),
        };
      }),
    };

    const committed = this.commitStackEdit(
      input.projectId,
      resolved.projection,
      nextComposition,
      input.clipId,
      "effect_configure",
    );
    if (!committed.accepted) {
      return { accepted: false, issue: committed.issue };
    }

    this.inspectorDraftState.clearInspectorDraft({
      kind: "effect",
      projectId: input.projectId,
      clipId: input.clipId,
      effectEntryId: input.effectEntryId,
      parameters: resolved.entry.parameters,
    });

    return {
      accepted: true,
      compositionVersion: committed.compositionVersion,
    };
  }

  reorderEffect(input: {
    projectId: string;
    clipId: string;
    effectEntryId: string;
    destinationIndex: number;
  }): {
    accepted: boolean;
    orderedEffectEntryIds?: string[];
    compositionVersion?: number;
    issue?: BrowserRuntimeIssue;
  } {
    // 
    const resolved = this.resolveEffectClip(input.projectId, input.clipId);
    if ("issue" in resolved) {
      return { accepted: false, issue: resolved.issue };
    }

    const effects = resolved.clip.effects;
    const sourceIndex = effects.findIndex(
      (entry) => entry.effectEntryId === input.effectEntryId,
    );
    if (sourceIndex < 0) {
      return {
        accepted: false,
        issue: makeIssue(
          "effect_entry_not_found",
          "The selected effect is no longer available.",
        ),
      };
    }

    if (
      !Number.isSafeInteger(input.destinationIndex) ||
      input.destinationIndex < 0 ||
      input.destinationIndex >= effects.length
    ) {
      return {
        accepted: false,
        issue: makeIssue(
          "effect_destination_invalid",
          "Choose a valid position in the selected clip's effect stack.",
        ),
      };
    }

    if (sourceIndex === input.destinationIndex) {
      return {
        accepted: true,
        orderedEffectEntryIds: effects.map((entry) => entry.effectEntryId),
        compositionVersion:
          this.compositionPreviewController.getCompositionVersion(
            input.projectId,
          ),
      };
    }

    const reorderedEffects = [...effects];
    const [movedEntry] = reorderedEffects.splice(sourceIndex, 1);
    reorderedEffects.splice(input.destinationIndex, 0, movedEntry);

    const composition = resolved.projection.workingComposition;
    const nextComposition: ProjectCompositionConsistencyAggregate = {
      ...composition,
      clips: composition.clips.map((clip) =>
        clip.clipId === input.clipId && clip.kind !== "audio"
          ? { ...clip, effects: reorderedEffects }
          : clip,
      ),
    };

    const committed = this.commitStackEdit(
      input.projectId,
      resolved.projection,
      nextComposition,
      input.clipId,
      "effect_reorder",
    );
    if (!committed.accepted) {
      return { accepted: false, issue: committed.issue };
    }

    const updatedClip = committed.composition.clips.find(
      (clip) => clip.clipId === input.clipId,
    );
    if (updatedClip === undefined || updatedClip.kind === "audio") {
      throw new Error("The accepted effect reorder lost its target clip.");
    }

    return {
      accepted: true,
      orderedEffectEntryIds: updatedClip.effects.map(
        (entry) => entry.effectEntryId,
      ),
      compositionVersion: committed.compositionVersion,
    };
  }

  removeEffect(input: {
    projectId: string;
    clipId: string;
    effectEntryId: string;
  }): {
    accepted: boolean;
    removedEffectEntryId?: string;
    compositionVersion?: number;
    issue?: BrowserRuntimeIssue;
  } {
    // 
    const resolved = this.resolveEffectTarget(
      input.projectId,
      input.clipId,
      input.effectEntryId,
    );
    if ("issue" in resolved) {
      return { accepted: false, issue: resolved.issue };
    }

    const composition = resolved.projection.workingComposition;
    const nextComposition: ProjectCompositionConsistencyAggregate = {
      ...composition,
      clips: composition.clips.map((clip) =>
        clip.clipId === input.clipId && clip.kind !== "audio"
          ? {
              ...clip,
              effects: clip.effects.filter(
                (entry) => entry.effectEntryId !== input.effectEntryId,
              ),
            }
          : clip,
      ),
    };

    const committed = this.commitStackEdit(
      input.projectId,
      resolved.projection,
      nextComposition,
      input.clipId,
      "effect_remove",
    );
    if (!committed.accepted) {
      return { accepted: false, issue: committed.issue };
    }

    this.inspectorDraftState.clearInspectorDraft({
      kind: "effect",
      projectId: input.projectId,
      clipId: input.clipId,
      effectEntryId: input.effectEntryId,
      parameters: resolved.entry.parameters,
    });

    return {
      accepted: true,
      removedEffectEntryId: resolved.entry.effectEntryId,
      compositionVersion: committed.compositionVersion,
    };
  }

  private resolveEffectClip(
    projectId: string,
    clipId: string,
  ): EffectClipResolution {
    const projection = this.currentProjectProjection(projectId);
    if ("issue" in projection) {
      return { issue: projection.issue };
    }

    const clip = projection.projection.workingComposition.clips.find(
      (candidate) => candidate.clipId === clipId,
    );
    if (clip === undefined) {
      return {
        issue: makeIssue(
          "effect_clip_not_found",
          "The selected clip is no longer available in this project.",
        ),
      };
    }

    if (clip.kind === "audio") {
      return {
        issue: makeIssue(
          "visual_clip_required",
          "Visual effects can be applied only to video, image, or caption clips.",
        ),
      };
    }

    return { projection: projection.projection, clip };
  }

  private resolveEffectTarget(
    projectId: string,
    clipId: string,
    effectEntryId: string,
  ): EffectTargetResolution {
    const resolvedClip = this.resolveEffectClip(projectId, clipId);
    if ("issue" in resolvedClip) {
      return { issue: resolvedClip.issue };
    }

    const entry = resolvedClip.clip.effects.find(
      (candidate) => candidate.effectEntryId === effectEntryId,
    );
    if (entry === undefined) {
      return {
        issue: makeIssue(
          "effect_entry_not_found",
          "The selected effect is no longer available.",
        ),
      };
    }

    return {
      projection: resolvedClip.projection,
      clip: resolvedClip.clip,
      entry,
    };
  }

  private currentProjectProjection(
    projectId: string,
  ):
    | { projection: EditorWorkingProjectCompositionProjection }
    | { issue: BrowserRuntimeIssue } {
    if (this.editorCompositionState.getActiveProjectId() !== projectId) {
      return {
        issue: makeIssue(
          "project_context_mismatch",
          "The effect edit does not belong to the active project.",
        ),
      };
    }

    const projection =
      this.editorCompositionState.getProjectProjection(projectId);
    if (projection === null || projection.projectId !== projectId) {
      return {
        issue: makeIssue(
          "project_unavailable",
          "Open the project before editing its effects.",
        ),
      };
    }

    return { projection };
  }

  private matchingDraft(
    projectId: string,
    clipId: string,
    effectEntryId: string,
  ): EffectInspectorDraft | null {
    const draft = this.inspectorDraftState.getProjection().draft;
    return isMatchingEffectDraft(draft, projectId, clipId, effectEntryId)
      ? draft
      : null;
  }

  private retainDraftIssue(
    projectId: string,
    clipId: string,
    effectEntryId: string,
    validParameters: VisualEffectParameters,
    field: string,
    issue: BrowserRuntimeIssue,
  ): void {
    const projection = this.inspectorDraftState.getProjection();
    const currentDraft = projection.draft;

    if (
      currentDraft !== null &&
      !isMatchingEffectDraft(currentDraft, projectId, clipId, effectEntryId)
    ) {
      return;
    }

    this.inspectorDraftState.setInspectorDraft(
      {
        kind: "effect",
        projectId,
        clipId,
        effectEntryId,
        parameters: validParameters,
      },
      { ...projection.fieldErrors, [field]: issue.message },
    );
  }

  private commitStackEdit(
    projectId: string,
    priorProjection: EditorWorkingProjectCompositionProjection,
    nextComposition: ProjectCompositionConsistencyAggregate,
    clipId: string,
    commandKind: string,
  ): EffectCommitOutcome {
    // 
    const result = this.compositionAuthoringController.commitEdit({
      projectId,
      nextComposition,
      command: { kind: commandKind, affectedClipIds: [clipId] },
    });

    if (!result.accepted) {
      if (result.issue === undefined) {
        throw new Error(
          "A rejected composition edit must provide its contextual issue.",
        );
      }
      return { accepted: false, issue: result.issue };
    }

    if (result.projectId !== projectId || result.composition === undefined) {
      throw new Error(
        "An accepted effect edit must include its matching complete composition.",
      );
    }

    const committedProjection =
      this.editorCompositionState.getProjectProjection(projectId);
    if (
      committedProjection === null ||
      committedProjection.projectId !== projectId ||
      committedProjection.workingComposition !== result.composition ||
      committedProjection.projectId !== priorProjection.projectId
    ) {
      throw new Error(
        "The accepted effect edit is not observable in the shared project composition.",
      );
    }

    const compositionVersion =
      this.compositionPreviewController.getCompositionVersion(projectId);
    const cursor = this.editorUiState.getCursor(projectId);
    if (cursor === null || cursor.projectId !== projectId) {
      throw new Error(
        "The accepted effect edit has no project-scoped preview cursor.",
      );
    }

    this.compositionPreviewController.requestSample(
      projectId,
      cursor.playheadFrame,
      compositionVersion,
    );

    return {
      accepted: true,
      projection: committedProjection,
      composition: result.composition,
      compositionVersion,
    };
  }

}
