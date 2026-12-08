import { useEffect, useId, useRef, useState } from 'react';
import { Camera, ImageOff, ImagePlus, Trash2 } from 'lucide-react';
import { Dialog } from './dialog';
import { Button } from './button';
import { Notice } from './feedback';
import { Avatar } from './avatar';
import { cn } from './cn';
import { toast } from './toast';
import { useT, type TFunction } from '@/lib/i18n';
import { userMessageForError } from '@/lib/api/errors';
import { useImageRef } from '@/lib/image-ref';
import { compressImage, formatBytes, isImageCompressError, type CompressedImage, type ImagePreset } from '@/lib/image-compress';

export interface PhotoPickerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 'photo': round 384×384 preview; 'logo': square, aspect kept, up to 512×512. */
  kind: ImagePreset;
  title: string;
  description?: string;
  /** Name for the initials shown when there is no photo. */
  name?: string | null;
  /** Current image (URL or stored reference); enables "Remove". */
  current?: string | null;
  /** Uploads the compressed image. Throw to show the error in the dialog. */
  onSave: (image: Blob) => Promise<void>;
  /** Clears the current image. Omit to hide "Remove". */
  onRemove?: () => Promise<void>;
  /** Tests: replace the browser compressor. */
  compress?: (file: File, preset: ImagePreset) => Promise<CompressedImage>;
}

type Busy = 'compress' | 'save' | 'remove' | null;

function compressErrorMessage(t: TFunction, error: unknown): string {
  if (!isImageCompressError(error)) return t('photo.unreadable');
  switch (error.code) {
    case 'not-image': return t('photo.notImage');
    case 'too-large': return t('photo.tooLarge');
    case 'encode': return t('photo.encodeFailed');
    case 'output-too-large': return t('photo.outputTooLarge');
    default: return t('photo.unreadable');
  }
}

/**
 * Upload dialog for a profile photo or the gym logo: pick a file (on phones the picker also offers the camera), see
 * the compressed preview and the bytes saved, then Save / Cancel / Remove. Compression runs in the browser
 * (lib/image-compress.ts) so only a small WebP is uploaded.
 */
export function PhotoPicker({ open, onOpenChange, kind, title, description, name, current, onSave, onRemove, compress = compressImage }: PhotoPickerProps) {
  const t = useT();
  const inputId = useId();
  const statusId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [result, setResult] = useState<CompressedImage | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<string | null>(null);
  const attempt = useRef(0);
  const currentUrl = useImageRef(current);
  const isLogo = kind === 'logo';

  // Fresh state each time the dialog opens; previews are object URLs and are released.
  useEffect(() => {
    if (!open) {
      attempt.current += 1;
      setResult(null);
      setError(null);
      setBusy(null);
    }
  }, [open]);
  useEffect(() => {
    if (!result) {
      setPreview(null);
      return undefined;
    }
    const url = URL.createObjectURL(result.blob);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [result]);

  const choose = () => inputRef.current?.click();

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    const run = ++attempt.current;
    setError(null);
    setResult(null);
    setBusy('compress');
    try {
      const compressed = await compress(file, kind);
      if (run === attempt.current) setResult(compressed);
    } catch (cause) {
      if (run === attempt.current) setError(compressErrorMessage(t, cause));
    } finally {
      if (run === attempt.current) setBusy(null);
    }
  };

  const save = async () => {
    if (!result || busy) return;
    setBusy('save');
    setError(null);
    try {
      await onSave(result.blob);
      toast.success(isLogo ? t('photo.logoSaved') : t('photo.photoSaved'));
      onOpenChange(false);
    } catch (cause) {
      setError(userMessageForError(cause));
      setBusy(null);
    }
  };

  const remove = async () => {
    if (!onRemove || busy) return;
    setBusy('remove');
    setError(null);
    try {
      await onRemove();
      toast.success(isLogo ? t('photo.logoRemoved') : t('photo.photoRemoved'));
      onOpenChange(false);
    } catch (cause) {
      setError(userMessageForError(cause));
      setBusy(null);
    }
  };

  const shown = preview ?? currentUrl;
  const previewLabel = preview ? (isLogo ? t('photo.logoPreviewAlt') : t('photo.previewAlt')) : t('photo.currentPhoto');
  const working = busy !== null;
  const canRemove = Boolean(onRemove && current && !result);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => { if (!working || next) onOpenChange(next); }}
      dismissible={busy !== 'save' && busy !== 'remove'}
      title={title}
      description={description}
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={busy === 'save' || busy === 'remove'}>{t('common.cancel')}</Button>
          {canRemove && (
            <Button variant="outline" className="text-danger-fg" leftIcon={<Trash2 aria-hidden className="size-4" />} loading={busy === 'remove'} loadingText={t('photo.removing')} disabled={working} onClick={() => void remove()}>
              {isLogo ? t('photo.removeLogo') : t('photo.removePhoto')}
            </Button>
          )}
          <Button loading={busy === 'save'} loadingText={t('common.saving')} disabled={!result || working} onClick={() => void save()}>
            {isLogo ? t('photo.saveLogo') : t('photo.savePhoto')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col items-center gap-4 pb-2">
        <div
          className={cn(
            'relative flex items-center justify-center overflow-hidden border border-white/10 bg-surface-raised',
            isLogo ? 'size-36 rounded-3xl bg-[repeating-conic-gradient(rgba(255,255,255,0.06)_0%_25%,transparent_0%_50%)] bg-[length:16px_16px] p-2' : 'size-36 rounded-full',
          )}
        >
          {shown ? (
            <img
              src={shown}
              alt={previewLabel}
              className={cn('size-full', isLogo ? 'object-contain' : 'rounded-full object-cover')}
              data-testid="photo-preview"
            />
          ) : isLogo ? (
            <ImageOff aria-hidden className="size-8 text-muted" />
          ) : (
            <Avatar name={name} size="xl" className="size-full text-3xl" />
          )}
          {busy === 'compress' && (
            <span aria-hidden className="absolute inset-0 flex items-center justify-center bg-black/50">
              <span className="size-8 animate-spin rounded-full border-2 border-white/30 border-t-white" />
            </span>
          )}
        </div>

        <div id={statusId} role="status" aria-live="polite" className="min-h-5 text-center text-sm">
          {busy === 'compress' ? (
            <span className="text-muted">{t('photo.compressing')}</span>
          ) : result ? (
            <span>
              <span className="font-semibold text-fg tabular">{t('photo.compressed', { from: formatBytes(result.originalBytes), to: formatBytes(result.bytes) })}</span>
              <span className="block text-xs text-muted tabular">{t('photo.dimensions', { width: result.width, height: result.height })} · {result.type.replace('image/', '').toUpperCase()}</span>
            </span>
          ) : !current ? (
            <span className="text-muted">{t('photo.noPhoto')}</span>
          ) : null}
        </div>

        {error && <Notice tone="danger" className="w-full">{error}</Notice>}

        <input
          ref={inputRef}
          id={inputId}
          type="file"
          accept="image/*"
          hidden
          data-testid="photo-file-input"
          aria-describedby={statusId}
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = ''; // picking the same file again still fires change
            void onFile(file);
          }}
        />
        <Button
          variant="secondary"
          fullWidth
          className="rounded-full"
          leftIcon={result || current ? <Camera aria-hidden className="size-4" /> : <ImagePlus aria-hidden className="size-4" />}
          onClick={choose}
          disabled={busy === 'save' || busy === 'remove'}
        >
          {result ? t('photo.chooseAnother') : isLogo ? t('photo.chooseLogo') : t('photo.choosePhoto')}
        </Button>
        <p className="text-center text-xs text-muted">{isLogo ? t('photo.logoHint') : t('photo.photoHint')}</p>
      </div>
    </Dialog>
  );
}
