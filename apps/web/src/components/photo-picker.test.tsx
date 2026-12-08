import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PhotoPicker, type PhotoPickerProps } from './photo-picker';
import { ImageCompressError, type CompressedImage } from '@/lib/image-compress';
import { setImageRefSignerForTests } from '@/lib/image-ref';

const compressed: CompressedImage = {
  blob: new Blob([new Uint8Array(41 * 1024)], { type: 'image/webp' }),
  width: 384,
  height: 384,
  originalBytes: Math.round(3.4 * 1024 * 1024),
  bytes: 41 * 1024,
  type: 'image/webp',
};

function setup(overrides: Partial<PhotoPickerProps> = {}) {
  const props: PhotoPickerProps = {
    open: true,
    onOpenChange: vi.fn(),
    kind: 'photo',
    title: 'Your photo',
    name: 'Asha Patil',
    onSave: vi.fn(async () => undefined),
    compress: vi.fn(async () => compressed),
    ...overrides,
  };
  render(<PhotoPicker {...props} />);
  return props;
}

function pick(file = new File([new Uint8Array(10)], 'me.jpg', { type: 'image/jpeg' })) {
  const input = screen.getByTestId('photo-file-input') as HTMLInputElement;
  fireEvent.change(input, { target: { files: [file] } });
  return file;
}

describe('PhotoPicker', () => {
  beforeEach(() => {
    URL.createObjectURL = vi.fn(() => 'blob:preview');
    URL.revokeObjectURL = vi.fn();
  });
  afterEach(() => {
    setImageRefSignerForTests(null);
  });

  it('compresses the chosen file, shows the size saved and saves the compressed blob', async () => {
    const props = setup();
    expect(screen.getByRole('button', { name: 'Save photo' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Choose photo' })).toBeEnabled();
    const file = pick();
    expect(await screen.findByText('Compressed 3.4 MB → 41 KB')).toBeInTheDocument();
    expect(props.compress).toHaveBeenCalledWith(file, 'photo');
    expect(await screen.findByRole('img', { name: 'Preview of the new photo' })).toHaveAttribute('src', 'blob:preview');
    fireEvent.click(screen.getByRole('button', { name: 'Save photo' }));
    await waitFor(() => expect(props.onSave).toHaveBeenCalledWith(compressed.blob));
    await waitFor(() => expect(props.onOpenChange).toHaveBeenCalledWith(false));
  });

  it('shows a friendly message for a file that is not an image', async () => {
    setup({ compress: vi.fn(async () => { throw new ImageCompressError('not-image', 'x'); }) });
    pick(new File(['%PDF'], 'bill.pdf', { type: 'application/pdf' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('That file is not an image');
    expect(screen.getByRole('button', { name: 'Save photo' })).toBeDisabled();
  });

  it('keeps the dialog open and shows the error when saving fails', async () => {
    const props = setup({ onSave: vi.fn(async () => { throw new Error('offline'); }) });
    pick();
    await screen.findByText('Compressed 3.4 MB → 41 KB');
    fireEvent.click(screen.getByRole('button', { name: 'Save photo' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(props.onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it('removes the current photo', async () => {
    const onRemove = vi.fn(async () => undefined);
    const props = setup({ current: 'data:image/webp;base64,AAAA', onRemove });
    expect(screen.getByRole('img', { name: 'Current photo' })).toHaveAttribute('src', 'data:image/webp;base64,AAAA');
    fireEvent.click(screen.getByRole('button', { name: 'Remove photo' }));
    await waitFor(() => expect(onRemove).toHaveBeenCalled());
    await waitFor(() => expect(props.onOpenChange).toHaveBeenCalledWith(false));
  });

  it('shows a private-bucket photo through a signed URL', async () => {
    setImageRefSignerForTests(async (ref) => `https://example.test/signed/${ref}?token=1`);
    setup({ current: 'member-photos/g/m/photo-1.webp', onRemove: vi.fn() });
    await waitFor(() =>
      expect(screen.getByRole('img', { name: 'Current photo' })).toHaveAttribute('src', 'https://example.test/signed/member-photos/g/m/photo-1.webp?token=1'));
  });

  it('logo mode uses logo wording and no remove button without a logo', () => {
    setup({ kind: 'logo', title: 'Gym logo', onRemove: vi.fn() });
    expect(screen.getByRole('button', { name: 'Choose logo' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save logo' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Remove logo' })).not.toBeInTheDocument();
  });
});
