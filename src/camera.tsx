import { requireNativeView } from 'expo';
import type { Component } from 'react';
import type { NativeSyntheticEvent, ViewProps } from 'react-native';

import type { Frame, Rect } from './capture';

export type CapturedPhoto = { uri: string; width: number; height: number; lines: string[] };

/**
 * The back camera. `active`: runs only while true. `text`: recognise text, on frames and photos. `aspect`: the document's
 * width / height. `guide`: where the document goes, 0..1 of the view. Frames come about 6 times a second.
 */
export type DocumentCameraProps = ViewProps & {
  active: boolean;
  torch?: boolean;
  text?: boolean;
  aspect?: number;
  guide: Rect;
  onFrame?: (event: NativeSyntheticEvent<Frame>) => void;
  onCameraError?: (event: NativeSyntheticEvent<{ message: string }>) => void;
};

/** `capture`: a photo straightened to the document's edges (or cropped to the guide), as a JPEG in the cache. */
export type DocumentCamera = Component<DocumentCameraProps> & { capture(): Promise<CapturedPhoto> };

export const DocumentCamera = requireNativeView<DocumentCameraProps>('PassportReader') as unknown as new (props: DocumentCameraProps) => DocumentCamera;
