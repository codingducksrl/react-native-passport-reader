import type { Bytes } from './lds';
import Native from './native';

export type { AccessKey, Mrz } from './mrz';
export type { Bytes, DocumentDetails, Face, PersonalDetails } from './lds';
export type { Check } from './native';
export type { Frame, MrzFormat, Rect } from './capture';
export type { Texts } from './texts';
export type { Document, Holder, Name } from './details';
export { parseMrz } from './mrz';
export * from './read';
export { mrzFromLines, tracker } from './capture';
export { DocumentCamera, type CapturedPhoto, type DocumentCameraProps } from './camera';
export {
  useDocumentScan,
  type ChipState,
  type Details,
  type DocumentType,
  type ErrorReason,
  type FlowOptions,
  type Photo,
  type Progress,
  type ScanResult,
  type ScanState,
  type Side,
} from './flow';
export * from './scanner';
export { TEXTS } from './texts';

export const requestCameraPermission = () => Native.requestCameraPermission();

/**
 * Writes a JPEG or JPEG 2000 image, such as a face from the chip (`chip.faces`), as a JPEG file in the cache; its
 * file:// URI. React Native's `Image` can't show JPEG 2000.
 */
export const toJpeg = (image: Bytes) => Native.toJpeg(image);
