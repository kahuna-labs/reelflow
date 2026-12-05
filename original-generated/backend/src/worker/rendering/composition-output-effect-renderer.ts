import { TimelineClipKind, VisualEffectKind } from "../../domain/enums";
import type {
  CanvasRgbColor,
  TimelineClipEntity,
  VisualEffectParameters,
  VisualEffectStackEntryEntity,
} from "../../domain/composition";

/** The worker consumes filter-graph operations as strings. */
type FfmpegFilterOperation = string;

type NormalizedRgb = {
  red: string;
  green: string;
  blue: string;
};

function normalizedRgb(): NormalizedRgb {
  return {
    red: "r(X,Y)/255",
    green: "g(X,Y)/255",
    blue: "b(X,Y)/255",
  };
}

function boundedPercent(
  value: number,
  minimum: number,
  maximum: number,
  effectEntryId: string,
  parameterName: string,
): number {
  if (!Number.isFinite(value) || value < minimum || value > maximum) {
    throw new RangeError(
      `Effect ${effectEntryId} parameter ${parameterName} must be between ${minimum} and ${maximum}.`,
    );
  }

  return value;
}

function channelValue(expression: string): string {
  return `min(255,max(0,(${expression})*255))`;
}

function geqRgb(
  red: string,
  green: string,
  blue: string,
): FfmpegFilterOperation {
  return (
    `geq=r='${channelValue(red)}':` +
    `g='${channelValue(green)}':` +
    `b='${channelValue(blue)}':` +
    "a='alpha(X,Y)'"
  );
}

function numberLiteral(value: number): string {
  if (!Number.isFinite(value)) {
    throw new RangeError("An effect produced a non-finite filter parameter.");
  }

  return String(Number(value.toPrecision(12)));
}

function luma(rgb: NormalizedRgb): string {
  return `(0.2126*${rgb.red}+0.7152*${rgb.green}+0.0722*${rgb.blue})`;
}

function validateColor(color: CanvasRgbColor, effectEntryId: string): string {
  const channels = [
    ["red", color.red],
    ["green", color.green],
    ["blue", color.blue],
  ] as const;

  for (const [name, value] of channels) {
    if (!Number.isInteger(value) || value < 0 || value > 255) {
      throw new RangeError(
        `Effect ${effectEntryId} color channel ${name} must be an integer from 0 through 255.`,
      );
    }
  }

  return [color.red, color.green, color.blue]
    .map((channel) => channel.toString(16).padStart(2, "0"))
    .join("");
}

function sRGBToLinear(channel: string): string {
  return (
    `if(lte(${channel},0.04045),` +
    `${channel}/12.92,` +
    `pow((${channel}+0.055)/1.055,2.4))`
  );
}

function linearToSRGB(channel: string): string {
  return (
    `if(lte(${channel},0.0031308),` +
    `${channel}*12.92,` +
    `1.055*pow(${channel},0.416666666667)-0.055)`
  );
}

function applyEffect(
  parameters: VisualEffectParameters,
  effectEntryId: string,
): FfmpegFilterOperation | undefined {
  const rgb = normalizedRgb();

  switch (parameters.kind) {
    case VisualEffectKind.Brightness: {
      const amount = boundedPercent(
        parameters.amountPercent,
        -100,
        100,
        effectEntryId,
        "amountPercent",
      );
      if (amount === 0) {
        return undefined;
      }

      const offset = numberLiteral(amount / 100);
      return geqRgb(
        `${rgb.red}+${offset}`,
        `${rgb.green}+${offset}`,
        `${rgb.blue}+${offset}`,
      );
    }

    case VisualEffectKind.Contrast: {
      const amount = boundedPercent(
        parameters.amountPercent,
        0,
        200,
        effectEntryId,
        "amountPercent",
      );
      if (amount === 100) {
        return undefined;
      }

      const scale = numberLiteral(amount / 100);
      return geqRgb(
        `0.5+(${rgb.red}-0.5)*${scale}`,
        `0.5+(${rgb.green}-0.5)*${scale}`,
        `0.5+(${rgb.blue}-0.5)*${scale}`,
      );
    }

    case VisualEffectKind.Saturation: {
      const amount = boundedPercent(
        parameters.amountPercent,
        0,
        200,
        effectEntryId,
        "amountPercent",
      );
      if (amount === 100) {
        return undefined;
      }

      const scale = numberLiteral(amount / 100);
      const luminance = luma(rgb);
      return geqRgb(
        `${luminance}+(${rgb.red}-${luminance})*${scale}`,
        `${luminance}+(${rgb.green}-${luminance})*${scale}`,
        `${luminance}+(${rgb.blue}-${luminance})*${scale}`,
      );
    }

    case VisualEffectKind.HueShift: {
      const degrees = boundedPercent(
        parameters.degrees,
        -180,
        180,
        effectEntryId,
        "degrees",
      );
      if (degrees === 0) {
        return undefined;
      }

      const angle = (degrees * Math.PI) / 180;
      const cosine = numberLiteral(Math.cos(angle));
      const sine = numberLiteral(Math.sin(angle));
      const intensity = luma(rgb);
      const i = `(0.596*${rgb.red}-0.274*${rgb.green}-0.322*${rgb.blue})`;
      const q = `(0.211*${rgb.red}-0.523*${rgb.green}+0.312*${rgb.blue})`;
      const rotatedI = `(${cosine}*${i}-${sine}*${q})`;
      const rotatedQ = `(${sine}*${i}+${cosine}*${q})`;

      return geqRgb(
        `${intensity}+0.956*${rotatedI}+0.621*${rotatedQ}`,
        `${intensity}-0.272*${rotatedI}-0.647*${rotatedQ}`,
        `${intensity}-1.106*${rotatedI}+1.703*${rotatedQ}`,
      );
    }

    case VisualEffectKind.Exposure: {
      const stops = boundedPercent(
        parameters.stops,
        -2,
        2,
        effectEntryId,
        "stops",
      );
      if (stops === 0) {
        return undefined;
      }

      const multiplier = numberLiteral(2 ** stops);
      const exposed = (channel: string): string => {
        const linear = `min(1,max(0,(${sRGBToLinear(channel)})*${multiplier}))`;
        return linearToSRGB(linear);
      };

      return geqRgb(
        exposed(rgb.red),
        exposed(rgb.green),
        exposed(rgb.blue),
      );
    }

    case VisualEffectKind.Gamma: {
      const gamma = boundedPercent(
        parameters.gamma,
        0.5,
        2,
        effectEntryId,
        "gamma",
      );
      if (gamma === 1) {
        return undefined;
      }

      const exponent = numberLiteral(1 / gamma);
      return geqRgb(
        `pow(max(0,${rgb.red}),${exponent})`,
        `pow(max(0,${rgb.green}),${exponent})`,
        `pow(max(0,${rgb.blue}),${exponent})`,
      );
    }

    case VisualEffectKind.Grayscale: {
      const amount = boundedPercent(
        parameters.amountPercent,
        0,
        100,
        effectEntryId,
        "amountPercent",
      );
      if (amount === 0) {
        return undefined;
      }

      const mix = numberLiteral(amount / 100);
      const luminance = luma(rgb);
      return geqRgb(
        `${rgb.red}+(${luminance}-${rgb.red})*${mix}`,
        `${rgb.green}+(${luminance}-${rgb.green})*${mix}`,
        `${rgb.blue}+(${luminance}-${rgb.blue})*${mix}`,
      );
    }

    case VisualEffectKind.Sepia: {
      const amount = boundedPercent(
        parameters.amountPercent,
        0,
        100,
        effectEntryId,
        "amountPercent",
      );
      if (amount === 0) {
        return undefined;
      }

      const mix = numberLiteral(amount / 100);
      const sepiaRed = `(0.393*${rgb.red}+0.769*${rgb.green}+0.189*${rgb.blue})`;
      const sepiaGreen = `(0.349*${rgb.red}+0.686*${rgb.green}+0.168*${rgb.blue})`;
      const sepiaBlue = `(0.272*${rgb.red}+0.534*${rgb.green}+0.131*${rgb.blue})`;

      return geqRgb(
        `${rgb.red}+(${sepiaRed}-${rgb.red})*${mix}`,
        `${rgb.green}+(${sepiaGreen}-${rgb.green})*${mix}`,
        `${rgb.blue}+(${sepiaBlue}-${rgb.blue})*${mix}`,
      );
    }

    case VisualEffectKind.GaussianBlur: {
      const radius = boundedPercent(
        parameters.radiusPixels,
        0,
        20,
        effectEntryId,
        "radiusPixels",
      );
      if (radius === 0) {
        return undefined;
      }

      return `gblur=sigma=${numberLiteral(radius)}:planes=7`;
    }

    case VisualEffectKind.Sharpen: {
      const strength = boundedPercent(
        parameters.strengthPercent,
        0,
        100,
        effectEntryId,
        "strengthPercent",
      );
      if (strength === 0) {
        return undefined;
      }

      const amount = numberLiteral(strength / 100);
      return (
        `unsharp=lx=5:ly=5:la=${amount}:` +
        `cx=5:cy=5:ca=${amount}:ax=5:ay=5:aa=0`
      );
    }

    case VisualEffectKind.Vignette: {
      const strength = boundedPercent(
        parameters.strengthPercent,
        0,
        100,
        effectEntryId,
        "strengthPercent",
      );
      if (strength === 0) {
        return undefined;
      }

      const amount = numberLiteral(strength / 100);
      const normalizedX = "((X-639.5)/639.5)";
      const normalizedY = "((Y-359.5)/359.5)";
      const radialFalloff =
        `min(1,(${normalizedX}*${normalizedX}+` +
        `${normalizedY}*${normalizedY})/2)`;
      const multiplier = `(1-${amount}*${radialFalloff})`;

      return geqRgb(
        `${rgb.red}*${multiplier}`,
        `${rgb.green}*${multiplier}`,
        `${rgb.blue}*${multiplier}`,
      );
    }

    case VisualEffectKind.Pixelate: {
      const blockSize = boundedPercent(
        parameters.blockSizePixels,
        2,
        32,
        effectEntryId,
        "blockSizePixels",
      );
      if (!Number.isInteger(blockSize)) {
        throw new RangeError(
          `Effect ${effectEntryId} parameter blockSizePixels must be an integer.`,
        );
      }

      return `pixelize=width=${blockSize}:height=${blockSize}:mode=avg`;
    }

    case VisualEffectKind.ChromaKey: {
      const color = validateColor(parameters.keyColor, effectEntryId);
      const tolerance = boundedPercent(
        parameters.tolerancePercent,
        0,
        100,
        effectEntryId,
        "tolerancePercent",
      );

      return (
        `colorkey=color=0x${color}:` +
        `similarity=${numberLiteral(tolerance / 100)}:blend=0`
      );
    }

    default: {
      const unsupportedKind: never = parameters;
      throw new TypeError(
        `Effect ${effectEntryId} has an unsupported parameter kind: ${String(
          (unsupportedKind as { kind?: unknown }).kind,
        )}.`,
      );
    }
  }
}

export class CompositionOutputEffectRenderer {
  // 
  renderEffectStack(
    clip: TimelineClipEntity,
    effectStack: readonly VisualEffectStackEntryEntity[],
  ): readonly FfmpegFilterOperation[] {
    if (clip.kind === TimelineClipKind.Audio) {
      throw new TypeError("Visual effects cannot be applied to an audio clip.");
    }

    const operations: FfmpegFilterOperation[] = [];

    for (const entry of effectStack) {
      const operation = applyEffect(entry.parameters, entry.effectEntryId);
      if (operation !== undefined) {
        operations.push(operation);
      }
    }

    if (operations.length === 0) {
      return operations;
    }

    // Convert once so per-pixel operations can retain and address the alpha plane.
    return ["format=rgba", ...operations];
  }
}

// 
