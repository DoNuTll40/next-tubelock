'use client';

import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { ArrowLeft, ArrowRight, Check, CornerDownLeft, Eye, GripVertical, Image as ImageIcon, ImagePlus, Images, Link2, Maximize2, Minimize2, PanelRightClose, PanelRightOpen, Pencil, Plus, Trash2, X } from 'lucide-react';
import BrowserMediaImage from '@/components/BrowserMediaImage';
import { AnimatedTabs } from '@/components/ui/AnimatedTabs';
import DescriptionRichTextEditor from '@/components/ui/DescriptionRichTextEditor';
import HorizontalSplitter from '@/components/ui/HorizontalSplitter';
import RichDescription from '@/components/watch/RichDescription';
import { DESCRIPTION_ALBUM_IMAGE_LIMIT, descriptionImagePreviewSrc, parseDescriptionImageUrlList } from '@/lib/descriptionDocument.mjs';
import UploadDescriptionPreview from './UploadDescriptionPreview';
import styles from './UploadDescriptionEditor.module.css';
import DescriptionTemplates from './DescriptionTemplates';

const THUMBNAIL_EDGE = 960;
const THUMBNAIL_MIN_BYTES = 256 * 1024;
const PREPARE_CONCURRENCY = 3;
const SIDEBAR_MIN_WIDTH = 260;
const SIDEBAR_MAX_WIDTH = 720;
const EDITOR_MIN_WIDTH = 420;
const SIDEBAR_MAX_RATIO = 0.55;

// Full-size camera photos make a 50-image grid expensive to decode and paint.
// Small display copies keep the editor and live preview responsive; the original file is what gets uploaded.
async function createThumbnail(file) {
  if (file.size < THUMBNAIL_MIN_BYTES || typeof createImageBitmap !== 'function') return null;
  let bitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, THUMBNAIL_EDGE / Math.max(bitmap.width, bitmap.height));
    if (scale === 1) return null;
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.fillStyle = '#fff';
    context.fillRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, width, height);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.82));
    return blob ? URL.createObjectURL(blob) : null;
  } catch { return null; } finally { bitmap?.close(); }
}

const Photo = memo(function Photo({ photo, index, count, albumId, onRemove, onMove, onCaption, onDragStart, onDrop }) {
  return <li data-upload-photo="" draggable onDragStart={event => onDragStart(event, albumId, photo.id)} onDragOver={event => event.preventDefault()} onDrop={event => onDrop(event, albumId, photo.id)}>
    <div data-upload-photo-image="">
      <BrowserMediaImage src={photo.thumbSrc || descriptionImagePreviewSrc(photo.src)} alt={photo.alt || `ภาพที่ ${index + 1}`} loading="lazy" decoding="async" draggable={false} />
      <span data-upload-grip=""><GripVertical size={14} aria-hidden="true" /></span>
      <button type="button" data-upload-remove="" aria-label={`ลบภาพที่ ${index + 1}`} onClick={() => onRemove(albumId, photo)}><X size={14} /></button>
      {index === 0 && count > 1 && <span data-upload-cover="">ปกอัลบั้ม</span>}
    </div>
    <input aria-label={`คำบรรยายภาพที่ ${index + 1}`} placeholder="คำบรรยายภาพ" value={photo.alt} onChange={event => onCaption(albumId, photo.id, event.target.value)} />
    {count > 1 && <div data-upload-photo-order=""><span>{index + 1} / {count}</span><button type="button" disabled={index === 0} aria-label={`เลื่อนภาพที่ ${index + 1} ไปก่อนหน้า`} onClick={() => onMove(albumId, photo.id, -1)}><ArrowLeft size={13} /></button><button type="button" disabled={index === count - 1} aria-label={`เลื่อนภาพที่ ${index + 1} ไปถัดไป`} onClick={() => onMove(albumId, photo.id, 1)}><ArrowRight size={13} /></button></div>}
  </li>;
});

function formatUploadEta(seconds) {
  if (seconds < 60) return `${seconds} วินาที`;
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return `${minutes} นาที`;
  return `${Math.floor(minutes / 60)} ชม. ${minutes % 60} นาที`;
}

function DescriptionSaveProgress({ progress }) {
  const { completed = 0, total = 0, failed = 0, fraction = 0, bytesPerSecond = 0, etaSeconds = null } = progress ?? {};
  const label = completed === total ? 'กำลังบันทึกคำอธิบาย…' : fraction === 1 ? 'กำลังตรวจสอบภาพ…' : 'กำลังอัปโหลดภาพ…';
  const percent = Math.floor(fraction * 100);
  const speed = bytesPerSecond >= 1024 ** 2
    ? `${(bytesPerSecond / 1024 ** 2).toFixed(1)} MB/s`
    : `${Math.ceil(bytesPerSecond / 1024)} KB/s`;

  return <div data-upload-saving="">
    <span data-upload-spinner="" aria-hidden="true" />
    <div data-upload-saving-status="" role="status">
      <p>{label}</p>
      {total > 0 && <span>อัปโหลดสำเร็จ {completed}/{total} ภาพ{failed > 0 && ` · ยังไม่สำเร็จ ${failed} ภาพ`}</span>}
    </div>
    {total > 0 && <div data-upload-saving-details="">
      <progress data-upload-progress="" value={percent} max={100} aria-label="ความคืบหน้าการส่งข้อมูลภาพ" />
      <div>
        <span>{percent}%</span>
        <span>เฉลี่ย {bytesPerSecond > 0 ? speed : '—'}</span>
        <span>{etaSeconds === null ? 'เวลาที่เหลือ —' : `เหลือประมาณ ${formatUploadEta(etaSeconds)}`}</span>
      </div>
    </div>}
  </div>;
}

function ImageUrlImportForm({
  remainingSlots,
  disabled,
  heading,
  submitLabel = 'เพิ่มภาพ',
  onSubmitUrls,
  onClose,
  error,
}) {
  const [urlText, setUrlText] = useState('');
  const [caption, setCaption] = useState('');
  const inputRef = useRef(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const nonEmptyLines = useMemo(
    () => urlText.split(/\r?\n/).map(line => line.trim()).filter(Boolean),
    [urlText]
  );
  const singleMode = nonEmptyLines.length <= 1;

  function submit() {
    if (disabled || !nonEmptyLines.length) return;
    const ok = onSubmitUrls(urlText, singleMode ? caption : '');
    if (ok) {
      setUrlText('');
      setCaption('');
    }
  }

  function handleSubmit(event) {
    event.preventDefault();
    submit();
  }

  function handleKeyDown(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      submit();
    }
  }

  return (
    <form data-upload-link-form="" onSubmit={handleSubmit} onKeyDown={handleKeyDown}>
      <div data-upload-link-head="">
        <span>{heading || 'วางลิงก์รูปภาพ (https://) — ใส่หลายรูปได้ 1 ลิงก์ต่อบรรทัด'}</span>
        <span>
          {nonEmptyLines.length > 0
            ? `ตรวจพบ ${nonEmptyLines.length} ลิงก์`
            : `เพิ่มได้อีก ${remainingSlots} รูป`}
        </span>
      </div>
      <label>
        <span className="sr-only">ลิงก์รูปภาพ (https://)</span>
        <textarea
          ref={inputRef}
          rows={nonEmptyLines.length > 1 ? Math.min(5, nonEmptyLines.length + 1) : 2}
          aria-label="ลิงก์รูปภาพ (https://)"
          placeholder={'https://example.com/photo-1.jpg\nhttps://example.com/photo-2.jpg'}
          value={urlText}
          onChange={event => setUrlText(event.target.value)}
          spellCheck={false}
          required
        />
      </label>
      {singleMode && (
        <label>
          <span className="sr-only">คำบรรยายภาพจากลิงก์</span>
          <input
            type="text"
            aria-label="คำบรรยายภาพจากลิงก์"
            placeholder="คำบรรยายภาพ (ไม่บังคับ)"
            maxLength={1000}
            value={caption}
            onChange={event => setCaption(event.target.value)}
          />
        </label>
      )}
      <div data-upload-link-actions="">
        <button className="brand-action" type="submit" data-upload-link-submit="" disabled={disabled || !nonEmptyLines.length}>
          <Link2 size={14} aria-hidden="true" />
          {nonEmptyLines.length > 1 ? `${submitLabel} (${Math.min(nonEmptyLines.length, remainingSlots)} ลิงก์)` : submitLabel}
        </button>
        <button type="button" data-upload-link-cancel="" onClick={onClose}>
          ยกเลิก
        </button>
        <span data-upload-link-hint="">กด Ctrl+Enter เพื่อเพิ่มทันที</span>
      </div>
      {error && <p data-upload-link-error="" role="alert">{error}</p>}
    </form>
  );
}

export default function UploadDescriptionEditor({ value, onSave, title, tags = [], previewMeta, draftNote, fileOptions, includeTimestamp }) {
  const [edit, setEdit] = useState(null);
  const { text: description, document: richDocument, albums } = edit ?? value;
  const [view, setView] = useState('edit');
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);
  const [saving, setSaving] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(null);
  const [imageLinkOpen, setImageLinkOpen] = useState(false);
  const [imageLinkError, setImageLinkError] = useState('');
  const [albumLinkId, setAlbumLinkId] = useState(null);
  const [albumLinkError, setAlbumLinkError] = useState('');
  const [dragOver, setDragOver] = useState(null);
  const [announcement, setAnnouncement] = useState('');
  const [prepare, setPrepare] = useState(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [fullscreenPreview, setFullscreenPreview] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarWidth, setSidebarWidth] = useState(null);
  const [resizingSidebar, setResizingSidebar] = useState(false);
  const dialog = useRef(null);
  const dialogBody = useRef(null);
  const columnsRef = useRef(null);
  const sidebarBody = useRef(null);
  const viewScroll = useRef({ edit: 0, preview: 0 });
  const manageSections = useRef(new Map());
  const dialogHeading = useRef(null);
  const editButton = useRef(null);
  const closing = useRef(false);
  const addingFiles = useRef(false);
  const edited = useRef(false);
  const backdropPressed = useRef(false);
  const picker = useRef(null);
  const richEditor = useRef(null);
  const targetAlbum = useRef(null);
  const addFilesRef = useRef(null);
  const objectUrls = useRef(new Set());
  const mounted = useRef(true);
  const descriptionId = useId();
  const dialogTitleId = useId();
  const dialogHelpId = useId();
  const reduceMotion = useReducedMotion();
  const total = albums.reduce((sum, album) => sum + album.images.length, 0);
  const singleCount = albums.filter(album => album.images.length === 1).length;
  const albumCount = albums.filter(album => album.images.length > 1).length;
  const attachmentSummary = [albumCount ? `${albumCount} อัลบั้ม` : '', singleCount ? `${singleCount} ภาพเดี่ยว` : '', albumCount ? `${total} รูป` : ''].filter(Boolean).join(' · ') || 'ยังไม่มีภาพแนบ';
  // Editor, covers and live preview show the lightweight copy so large originals are never decoded for display.
  const displayAlbums = useMemo(() => albums.map(album => ({
    ...album,
    images: album.images.map(image => (image.thumbSrc ? { ...image, src: image.thumbSrc } : image)),
  })), [albums]);
  const readyAlbums = useMemo(() => displayAlbums.filter(album => album.images.length).map(album => ({ ...album, title: album.title.trim() || 'อัลบั้มไม่มีชื่อ' })), [displayAlbums]);
  const preparingLabel = prepare?.total ? `กำลังเตรียมภาพ ${prepare.done}/${prepare.total}…` : 'กำลังเตรียมภาพ…';

  useEffect(() => {
    mounted.current = true;
    const urls = objectUrls.current;
    return () => { mounted.current = false; urls.forEach(url => URL.revokeObjectURL(url)); urls.clear(); };
  }, []);

  useEffect(() => {
    if (!dialogOpen) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = previous; };
  }, [dialogOpen]);

  useLayoutEffect(() => {
    if (window.matchMedia('(max-width: 1023px)').matches) {
      dialogBody.current.scrollTop = viewScroll.current[view];
    }
  }, [view]);

  function switchView(next) {
    if (next === view) return;
    viewScroll.current[view] = dialogBody.current.scrollTop;
    setView(next);
  }

  function manageAlbum(id) {
    const scrollToAlbum = () => {
      const section = manageSections.current.get(id);
      if (!section) return;
      const body = isFullscreen && sidebarBody.current ? sidebarBody.current : dialogBody.current;
      if (!body) return;
      section.focus({ preventScroll: true });
      const top = body.scrollTop + section.getBoundingClientRect().top - body.getBoundingClientRect().top;
      body.scrollTo({ top: top - 16, behavior: reduceMotion ? 'instant' : 'smooth' });
    };
    if (isFullscreen && !sidebarOpen) {
      setSidebarOpen(true);
      requestAnimationFrame(scrollToAlbum);
      return;
    }
    scrollToAlbum();
  }

  function openEditor() {
    if (dialog.current.open) return;
    closing.current = false;
    edited.current = false;
    setEdit({
      ...value,
      albums: value.albums.map(album => ({
        ...album,
        images: album.images.map((image, index) => ({ ...image, id: image.id || `${album.id}-${index}` })),
      })),
    });
    setError('');
    setImageLinkOpen(false);
    setImageLinkError('');
    setAlbumLinkId(null);
    setAlbumLinkError('');
    viewScroll.current = { edit: 0, preview: 0 };
    setView('edit');
    dialog.current.showModal();
    dialogBody.current.scrollTop = 0;
    setDialogOpen(true);
    dialogHeading.current?.focus({ preventScroll: true });
  }

  async function closeEditor() {
    if (!dialog.current?.open || closing.current || addingFiles.current) return;
    closing.current = true;
    const element = dialog.current;
    if (edited.current) {
      setSaving(true);
      setError('');
      try {
        const next = { document: richDocument, albums, text: description };
        const pendingCount = fileOptions ? albums.reduce((sum, album) => sum + album.images.filter(image => image.file).length, 0) : 0;
        if (pendingCount) {
          setUploadProgress({ total: pendingCount });
          let lastUpdate = -Infinity;
          let lastSettledCount = -1;
          await onSave(next, {
            onProgress(update) {
              const now = performance.now();
              const settledCount = update.completed + update.failed;
              if (settledCount === lastSettledCount && now - lastUpdate < 250) return;
              lastUpdate = now;
              lastSettledCount = settledCount;
              if (mounted.current) setUploadProgress(update);
            },
          });
        } else {
          await onSave(next);
        }
      } catch (error) {
        closing.current = false;
        setSaving(false);
        setUploadProgress(null);
        setError(error.message || 'เก็บการแก้ไขไม่สำเร็จ กรุณาลองอีกครั้ง');
        requestAnimationFrame(() => dialog.current?.querySelector('[data-upload-error]')?.focus({ preventScroll: true }));
        return;
      }
    }
    if (!reduceMotion) {
      const animation = element.animate([{ opacity: 1, transform: 'translateY(0)' }, { opacity: 0, transform: 'translateY(8px)' }], { duration: 150, easing: 'ease-in' });
      try { await animation.finished; } catch { /* A detached dialog needs no exit animation. */ }
    }
    element.close();
  }

  function changeDocument(nextDocument, text) {
    edited.current = true;
    setEdit(current => current && ({ ...current, document: nextDocument, text }));
  }

  const changeAlbums = useCallback(update => {
    edited.current = true;
    setEdit(current => current && ({ ...current, albums: update(current.albums) }));
  }, []);

  const updateAlbum = useCallback((id, update) => {
    changeAlbums(current => current.map(album => album.id === id ? update(album) : album));
  }, [changeAlbums]);

  const release = useCallback(photo => {
    for (const url of [photo.src, photo.thumbSrc]) {
      if (url && objectUrls.current.delete(url)) URL.revokeObjectURL(url);
    }
  }, []);

  const removePhoto = useCallback((albumId, photo) => {
    release(photo);
    updateAlbum(albumId, album => ({ ...album, images: album.images.filter(item => item.id !== photo.id) }));
  }, [release, updateAlbum]);

  const captionPhoto = useCallback((albumId, photoId, alt) => {
    updateAlbum(albumId, album => ({ ...album, images: album.images.map(item => item.id === photoId ? { ...item, alt } : item) }));
  }, [updateAlbum]);

  const startPhotoDrag = useCallback((event, albumId, photoId) => {
    event.dataTransfer.setData('application/x-tubelock-photo', JSON.stringify({ albumId, photoId }));
    event.dataTransfer.effectAllowed = 'move';
  }, []);

  function selectFiles(id = null) {
    targetAlbum.current = id;
    picker.current.click();
  }

  function createAlbum() {
    const id = crypto.randomUUID();
    changeAlbums(current => [...current, { id, title: '', images: [] }]);
    richEditor.current?.insertAlbum(id);
  }

  async function addFiles(files, id = null) {
    if (!files.length || addingFiles.current || closing.current) return;
    const existingCount = albums.find(album => album.id === id)?.images.length ?? 0;
    if (existingCount >= DESCRIPTION_ALBUM_IMAGE_LIMIT) {
      setError(`อัลบั้มหนึ่งมีได้สูงสุด ${DESCRIPTION_ALBUM_IMAGE_LIMIT} รูป`);
      return;
    }
    addingFiles.current = true;
    setAdding(true); setError('');
    const failed = [];
    const accepted = [];
    for (const file of files) {
      const supported = fileOptions ? fileOptions.types.includes(file.type) && file.size > 0 : file.type.startsWith('image/');
      if (!supported) { failed.push(file.name); continue; }
      if (existingCount + accepted.length >= DESCRIPTION_ALBUM_IMAGE_LIMIT) break;
      accepted.push(file);
    }
    setPrepare({ done: 0, total: accepted.length });
    const slots = new Array(accepted.length).fill(null);
    let cursor = 0;
    let done = 0;
    const prepareNext = async () => {
      while (cursor < accepted.length) {
        const index = cursor++;
        const file = accepted[index];
        const src = URL.createObjectURL(file);
        const created = [src];
        try {
          if (!fileOptions) {
            const decoded = new Image(); decoded.src = src; await decoded.decode();
          }
          const thumbSrc = await createThumbnail(file);
          if (thumbSrc) created.push(thumbSrc);
          if (!mounted.current) {
            created.forEach(url => URL.revokeObjectURL(url));
          } else {
            created.forEach(url => objectUrls.current.add(url));
            slots[index] = { id: crypto.randomUUID(), src, ...(thumbSrc && { thumbSrc }), alt: '', name: file.name, ...(fileOptions && { file }) };
          }
        } catch {
          created.forEach(url => URL.revokeObjectURL(url));
          failed.push(file.name);
        }
        done += 1;
        if (mounted.current) setPrepare({ done, total: accepted.length });
      }
    };
    await Promise.all(Array.from({ length: Math.min(PREPARE_CONCURRENCY, accepted.length) }, prepareNext));
    if (!mounted.current) return;
    const photos = slots.filter(Boolean);
    if (photos.length) {
      const destination = id || crypto.randomUUID();
      changeAlbums(current => {
        if (current.some(album => album.id === destination)) return current.map(album => album.id === destination ? { ...album, images: [...album.images, ...photos] } : album);
        return [...current, { id: destination, title: '', images: photos }];
      });
      richEditor.current?.insertAlbum(destination, true);
      setAnnouncement(`เพิ่ม ${photos.length} ภาพแล้ว`);
    }
    if (failed.length) setError(`เพิ่มภาพไม่ได้ ${failed.length} ไฟล์ ${fileOptions?.help || 'กรุณาเลือกไฟล์ภาพที่เบราว์เซอร์รองรับ'}`);
    if (photos.length + failed.length < files.length) setError(`อัลบั้มหนึ่งมีได้สูงสุด ${DESCRIPTION_ALBUM_IMAGE_LIMIT} รูป เพิ่มภาพได้ ${photos.length} จาก ${files.length} ไฟล์`);
    addingFiles.current = false;
    setPrepare(null);
    setAdding(false);
  }

  useEffect(() => { addFilesRef.current = addFiles; });

  function addImagesFromUrl(rawText, caption, targetId = null) {
    if (addingFiles.current || closing.current) return false;
    const target = targetId ? albums.find(album => album.id === targetId) : null;
    const existingCount = target?.images.length ?? 0;
    const remainingSlots = Math.max(0, DESCRIPTION_ALBUM_IMAGE_LIMIT - existingCount);
    const setTargetError = targetId ? setAlbumLinkError : setImageLinkError;

    if (remainingSlots <= 0) {
      setTargetError(`อัลบั้มหนึ่งมีได้สูงสุด ${DESCRIPTION_ALBUM_IMAGE_LIMIT} รูป`);
      return false;
    }

    const { images, invalidCount, overflowCount, totalLines } = parseDescriptionImageUrlList(rawText, {
      caption,
      maxCount: remainingSlots,
    });

    if (!images.length) {
      setTargetError('กรุณาใช้ลิงก์รูปภาพที่ขึ้นต้นด้วย https:// ที่ถูกต้อง');
      return false;
    }

    const photos = images.map(image => ({ id: crypto.randomUUID(), ...image }));
    const destination = target ? target.id : crypto.randomUUID();
    changeAlbums(current => {
      if (current.some(album => album.id === destination)) {
        return current.map(album => album.id === destination ? { ...album, images: [...album.images, ...photos] } : album);
      }
      return [...current, { id: destination, title: '', images: photos }];
    });
    richEditor.current?.insertAlbum(destination, true);
    setAnnouncement(`เพิ่ม ${photos.length} ภาพจาก URL แล้ว`);

    const warnings = [];
    if (invalidCount > 0) warnings.push(`ข้ามลิงก์ที่ไม่ถูกต้อง ${invalidCount} รายการ (ต้องขึ้นต้นด้วย https://)`);
    if (overflowCount > 0) warnings.push(`อัลบั้มหนึ่งมีได้สูงสุด ${DESCRIPTION_ALBUM_IMAGE_LIMIT} รูป เพิ่มได้ ${photos.length} จาก ${totalLines} ลิงก์`);
    if (warnings.length) {
      setError(warnings.join(' · '));
    } else {
      setError('');
    }

    setTargetError('');
    if (targetId) {
      setAlbumLinkId(null);
    } else {
      setImageLinkOpen(false);
    }
    return true;
  }

  function handleClose(event) {
    if (event.target !== event.currentTarget) return;
    closing.current = false;
    setSaving(false);
    setUploadProgress(null);
    setPrepare(null);
    setDialogOpen(false);
    setIsFullscreen(false);
    setFullscreenPreview(false);
    setSidebarOpen(true);
    setResizingSidebar(false);
    setEdit(null);
    if (fileOptions) {
      objectUrls.current.forEach(url => URL.revokeObjectURL(url));
      objectUrls.current.clear();
    }
    editButton.current?.focus({ preventScroll: true });
  }

  const movePhoto = useCallback((albumId, photoId, offset) => {
    updateAlbum(albumId, album => {
      const images = [...album.images];
      const from = images.findIndex(photo => photo.id === photoId);
      const to = from + offset;
      if (from < 0 || to < 0 || to >= images.length) return album;
      [images[from], images[to]] = [images[to], images[from]];
      return { ...album, images };
    });
  }, [updateAlbum]);

  const drop = useCallback((event, albumId, photoId) => {
    event.preventDefault(); event.stopPropagation(); setDragOver(null);
    if (event.dataTransfer.files.length) { void addFilesRef.current?.([...event.dataTransfer.files], albumId); return; }
    try {
      const source = JSON.parse(event.dataTransfer.getData('application/x-tubelock-photo'));
      if (source.albumId !== albumId || source.photoId === photoId) return;
      updateAlbum(albumId, album => {
        const images = [...album.images];
        const from = images.findIndex(photo => photo.id === source.photoId);
        const to = images.findIndex(photo => photo.id === photoId);
        if (from < 0 || to < 0) return album;
        images.splice(to, 0, images.splice(from, 1)[0]);
        return { ...album, images };
      });
    } catch { /* Other drag payloads are not gallery photos. */ }
  }, [updateAlbum]);

  function toggleFullscreen() {
    setIsFullscreen(current => {
      const next = !current;
      if (!next) setFullscreenPreview(false);
      else setSidebarOpen(true);
      return next;
    });
  }

  const previewCard = <>
    <div data-upload-watch=""><h3>{title || 'วิดีโอยังไม่มีชื่อ'}</h3><div data-upload-watch-desc="">{previewMeta && <p data-upload-meta="">{previewMeta}</p>}{tags.length > 0 && <p data-upload-tags="">{tags.map(tag => `#${tag}`).join(' ')}</p>}<UploadDescriptionPreview document={richDocument} albums={readyAlbums} /></div></div>
    {total > 0 && <p data-upload-preview-help="">แตะภาพเพื่อเปิดภาพเต็ม</p>}
  </>;

  const fullscreenPreviewContent = <>
    {previewMeta && <p data-upload-meta="">{previewMeta}</p>}
    {tags.length > 0 && <p data-upload-tags="">{tags.map(tag => `#${tag}`).join(' ')}</p>}
    {description.trim() || readyAlbums.length > 0
      ? <RichDescription document={richDocument} albums={readyAlbums} expanded />
      : <p data-upload-preview-empty="">ยังไม่มีคำอธิบาย</p>}
  </>;

  const imageLinkImportForm = imageLinkOpen && (
    <ImageUrlImportForm
      remainingSlots={DESCRIPTION_ALBUM_IMAGE_LIMIT}
      disabled={adding}
      heading="วางลิงก์รูปภาพ (https://) — ใส่หลายบรรทัดเพื่อสร้างอัลบั้มทันที"
      submitLabel="เพิ่มภาพจากลิงก์"
      error={imageLinkError}
      onSubmitUrls={(rawText, caption) => addImagesFromUrl(rawText, caption, null)}
      onClose={() => { setImageLinkOpen(false); setImageLinkError(''); }}
    />
  );

  const albumsPanel = <>
    <div data-upload-albums-heading=""><h3>ภาพแนบ <span>{attachmentSummary}</span></h3><span>สูงสุด {DESCRIPTION_ALBUM_IMAGE_LIMIT} รูปต่ออัลบั้ม</span></div>
    <p className="sr-only" aria-live="polite">{announcement}</p>
    <div data-upload-albums=""><AnimatePresence initial={false}>
      {edit && albums.map((album, albumIndex) => <motion.section key={album.id} ref={element => {
        if (element) manageSections.current.set(album.id, element);
        else manageSections.current.delete(album.id);
      }} tabIndex={-1} aria-label={album.title.trim() || `ภาพแนบที่ ${albumIndex + 1}`} data-upload-album="" data-drag-over={dragOver === album.id || undefined} initial={{ opacity: 0, y: reduceMotion ? 0 : 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: reduceMotion ? 0 : 0.18 }} onDragOver={event => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); setDragOver(album.id); } }} onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget)) setDragOver(null); }} onDrop={event => drop(event, album.id)}>
        <div data-upload-album-heading="">{album.images.length === 1 ? <><ImageIcon size={17} aria-hidden="true" /><strong data-upload-single-title="">ภาพแนบ</strong></> : <><Images size={17} aria-hidden="true" /><input aria-label={`ชื่ออัลบั้มที่ ${albumIndex + 1}`} placeholder="ตั้งชื่ออัลบั้ม…" value={album.title} onChange={event => updateAlbum(album.id, current => ({ ...current, title: event.target.value }))} /></>}<span>{album.images.length}/{DESCRIPTION_ALBUM_IMAGE_LIMIT} รูป</span><button type="button" data-upload-insert-album="" title="แทรกตรงเคอร์เซอร์" aria-label={`แทรก${album.images.length === 1 ? 'ภาพ' : 'อัลบั้ม'}ที่ ${albumIndex + 1} ในข้อความ`} onClick={() => richEditor.current?.insertAlbum(album.id)}><CornerDownLeft size={15} /></button><button type="button" disabled={adding} data-upload-delete-album="" aria-label={`ลบ${album.images.length === 1 ? 'ภาพแนบ' : 'อัลบั้ม'}ที่ ${albumIndex + 1}`} onClick={() => { richEditor.current?.removeAlbum(album.id); album.images.forEach(release); if (albumLinkId === album.id) { setAlbumLinkId(null); setAlbumLinkError(''); } changeAlbums(current => current.filter(item => item.id !== album.id)); }}><Trash2 size={15} /></button></div>
        <ul data-upload-photo-grid="">{album.images.map((photo, index) => <Photo key={photo.id} photo={photo} index={index} count={album.images.length} albumId={album.id} onRemove={removePhoto} onMove={movePhoto} onCaption={captionPhoto} onDragStart={startPhotoDrag} onDrop={drop} />)}</ul>
        <div data-upload-add-actions="">
          <button type="button" data-upload-add-photos="" disabled={adding || album.images.length >= DESCRIPTION_ALBUM_IMAGE_LIMIT} onClick={() => selectFiles(album.id)}>
            <ImagePlus size={16} />
            {album.images.length === 1 ? 'เพิ่มภาพเพื่อสร้างอัลบั้ม' : album.images.length ? 'เพิ่มภาพในอัลบั้ม' : 'เลือกภาพ หรือลากไฟล์มาวาง'}
          </button>
          <button
            type="button"
            data-upload-add-url=""
            data-active={albumLinkId === album.id || undefined}
            aria-expanded={albumLinkId === album.id}
            disabled={adding || album.images.length >= DESCRIPTION_ALBUM_IMAGE_LIMIT}
            onClick={() => {
              setAlbumLinkError('');
              setImageLinkOpen(false);
              setAlbumLinkId(current => current === album.id ? null : album.id);
            }}
          >
            <Link2 size={16} />
            เพิ่มจาก URL
          </button>
        </div>
        {albumLinkId === album.id && (
          <ImageUrlImportForm
            remainingSlots={Math.max(0, DESCRIPTION_ALBUM_IMAGE_LIMIT - album.images.length)}
            disabled={adding}
            heading={album.images.length === 1 ? 'วางลิงก์รูปภาพ (https://) เพื่อเพิ่มลงในอัลบั้มนี้ — ใส่หลายบรรทัดได้' : 'วางลิงก์รูปภาพ (https://) — เพิ่มได้หลายรูปพร้อมกัน 1 ลิงก์ต่อบรรทัด'}
            submitLabel="เพิ่มลงอัลบั้ม"
            error={albumLinkError}
            onSubmitUrls={(rawText, caption) => addImagesFromUrl(rawText, caption, album.id)}
            onClose={() => { setAlbumLinkId(null); setAlbumLinkError(''); }}
          />
        )}
      </motion.section>)}
    </AnimatePresence></div>
    {!albums.length && (
      <div data-upload-empty-group="">
        <button type="button" data-upload-empty="" onClick={() => selectFiles()}>
          <ImagePlus size={25} />
          <strong>เพิ่มภาพให้เรื่องราวของคุณ</strong>
          <span>เลือกหลายรูปเพื่อเริ่มอัลบั้มแรก</span>
        </button>
        <button
          type="button"
          data-upload-empty-url=""
          onClick={() => {
            setImageLinkOpen(true);
            setImageLinkError('');
            setAlbumLinkId(null);
          }}
        >
          <Link2 size={15} />
          หรือเพิ่มภาพจากลิงก์ URL (https://)
        </button>
      </div>
    )}
  </>;

  return <div className={styles.uploadLab}>
    <section data-upload-summary="" aria-label="สรุปคำอธิบายวิดีโอ">
      <div data-upload-summary-heading=""><h2>คำอธิบายวิดีโอ</h2><button ref={editButton} type="button" aria-haspopup="dialog" onClick={openEditor}><Pencil size={15} aria-hidden="true" />แก้ไขคำอธิบาย</button></div>
      <p data-upload-summary-text="">{description.trim() || 'เพิ่มคำอธิบายเพื่อบอกเล่าเรื่องราวของวิดีโอนี้'}</p>
      <div data-upload-summary-footer=""><Images size={16} aria-hidden="true" /><span>{attachmentSummary}</span><div data-upload-summary-covers="">{readyAlbums.slice(0, 3).map(album => <BrowserMediaImage key={album.id} src={descriptionImagePreviewSrc(album.images[0].src)} alt="" loading="lazy" decoding="async" />)}</div></div>
    </section>
    <dialog ref={dialog} data-upload-dialog="" data-fullscreen={isFullscreen || undefined} data-resizing={resizingSidebar || undefined} aria-labelledby={dialogTitleId} aria-describedby={dialogHelpId} onCancel={event => { if (event.target !== event.currentTarget) return; event.preventDefault(); void closeEditor(); }} onClose={handleClose} onPointerDown={event => { backdropPressed.current = event.target === event.currentTarget; }} onClick={event => { if (backdropPressed.current && event.target === event.currentTarget) void closeEditor(); }}>
      <div data-upload-dialog-layout="">
        {saving && <DescriptionSaveProgress progress={uploadProgress} />}
        <header data-upload-dialog-header="">
          <div><h2 ref={dialogHeading} tabIndex={-1} id={dialogTitleId}>แก้ไขคำอธิบาย</h2><p id={dialogHelpId}>จัดรูปแบบข้อความและวางอัลบั้มในตำแหน่งที่ต้องการ</p></div>
          <div data-upload-dialog-actions="">
            {edit && <DescriptionTemplates editor={richEditor} disabled={saving || adding} />}
            {isFullscreen && (
              <button type="button" data-upload-sidebar-toggle="" disabled={saving} aria-pressed={sidebarOpen} aria-label={sidebarOpen ? 'ซ่อนแถบภาพแนบ' : 'แสดงแถบภาพแนบ'} title={sidebarOpen ? 'ซ่อนแถบภาพแนบ' : 'แสดงแถบภาพแนบ'} onClick={() => setSidebarOpen(open => !open)}>
                {sidebarOpen ? <PanelRightClose size={18} aria-hidden="true" /> : <PanelRightOpen size={18} aria-hidden="true" />}
              </button>
            )}
            <button type="button" data-upload-fullscreen="" disabled={saving} aria-pressed={isFullscreen} aria-label={isFullscreen ? 'ย่อขนาดหน้าต่าง' : 'ขยายเต็มหน้าจอ'} title={isFullscreen ? 'ย่อขนาดหน้าต่าง' : 'ขยายเต็มหน้าจอ'} onClick={toggleFullscreen}>{isFullscreen ? <Minimize2 size={18} aria-hidden="true" /> : <Maximize2 size={18} aria-hidden="true" />}</button>
            <button type="button" disabled={adding || saving} aria-label="ปิดตัวแก้ไขคำอธิบาย" title="ปิด" onClick={() => void closeEditor()}><X size={20} aria-hidden="true" /></button>
          </div>
        </header>
        <div data-upload-mobile-tabs="" inert={saving}><AnimatedTabs label="มุมมองคำอธิบาย" variant="pill" behavior="filter" fullWidth tabs={[{ id: 'edit', label: 'แก้ไข' }, { id: 'preview', label: 'ตัวอย่างผู้ชม' }]} value={view} onChange={switchView} /></div>
        <div ref={dialogBody} data-upload-dialog-body="" inert={saving}>
    <div
      ref={columnsRef}
      data-upload-columns=""
      data-mobile-view={view}
      data-sidebar-collapsed={(isFullscreen && !sidebarOpen) || undefined}
      style={isFullscreen && sidebarWidth !== null
        ? { '--upload-sidebar-w': `clamp(${SIDEBAR_MIN_WIDTH}px, ${sidebarWidth}px, min(${SIDEBAR_MAX_WIDTH}px, calc(100vw - ${EDITOR_MIN_WIDTH}px), ${Math.round(SIDEBAR_MAX_RATIO * 100)}vw))` }
        : undefined}
    >
      <section data-upload-editor="" aria-label="ออกแบบคำอธิบายหน้า Upload">
        <label data-upload-label="" htmlFor={descriptionId}>คำอธิบาย</label>
        <div data-upload-description="" onDragOver={event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }} onDrop={event => { if (event.dataTransfer.files.length) drop(event, null); }}>
          {edit && <DescriptionRichTextEditor ref={richEditor} id={descriptionId} initialDocument={richDocument} albums={displayAlbums} onChange={changeDocument} onFiles={files => void addFiles(files)} onManageAlbum={manageAlbum} preview={isFullscreen ? fullscreenPreviewContent : null} previewOpen={isFullscreen && fullscreenPreview} onPreviewOpenChange={setFullscreenPreview} />}
          {!isFullscreen && <>
            <div data-upload-toolbar="">
              <button type="button" disabled={adding} onClick={() => selectFiles()}><ImagePlus size={16} />แนบภาพ</button>
              <button type="button" onClick={createAlbum}><Plus size={16} />สร้างอัลบั้ม</button>
              <button type="button" disabled={adding} aria-expanded={imageLinkOpen} onClick={() => { setImageLinkOpen(open => !open); setImageLinkError(''); setAlbumLinkId(null); }}><Link2 size={16} />แนบภาพจากลิงก์</button>
              {includeTimestamp && <button type="button" onClick={() => richEditor.current?.appendTimestamp()}><Plus size={16} />เพิ่มโครงร่างไทม์แสตมป์</button>}
              <span>{description.length.toLocaleString()} ตัวอักษร</span>
            </div>
            {imageLinkImportForm && <div data-upload-toolbar-link="">{imageLinkImportForm}</div>}
          </>}
        </div>
        <input ref={picker} type="file" multiple accept={fileOptions?.types.join(',') || 'image/*'} hidden aria-label="เลือกภาพแนบคำอธิบาย" onChange={event => { void addFiles([...event.target.files], targetAlbum.current); event.target.value = ''; }} />
        {!isFullscreen && albumsPanel}
      </section>
      {isFullscreen ? (
        <>
          <HorizontalSplitter
            value={sidebarWidth}
            min={SIDEBAR_MIN_WIDTH}
            max={SIDEBAR_MAX_WIDTH}
            minPrimary={EDITOR_MIN_WIDTH}
            maxRatio={SIDEBAR_MAX_RATIO}
            containerRef={columnsRef}
            secondaryRef={sidebarBody}
            onChange={setSidebarWidth}
            onReset={() => setSidebarWidth(null)}
            onDraggingChange={setResizingSidebar}
            disabled={!sidebarOpen}
            ariaLabel="ปรับขนาดแถบภาพแนบ"
          />
          <aside ref={sidebarBody} data-upload-sidebar="" aria-label="เครื่องมือและภาพแนบ" aria-hidden={!sidebarOpen || undefined} inert={!sidebarOpen || undefined}>
            <div data-upload-sidebar-inner="">
              <div data-upload-sidebar-actions="" data-count={includeTimestamp ? '4' : '3'}>
                <button type="button" disabled={adding} onClick={() => selectFiles()}><ImagePlus size={15} aria-hidden="true" /><span>แนบภาพ</span></button>
                <button type="button" onClick={createAlbum}><Plus size={15} aria-hidden="true" /><span>สร้างอัลบั้ม</span></button>
                <button type="button" disabled={adding} data-active={imageLinkOpen || undefined} aria-expanded={imageLinkOpen} onClick={() => { setImageLinkOpen(open => !open); setImageLinkError(''); setAlbumLinkId(null); }}><Link2 size={15} aria-hidden="true" /><span>แนบภาพจากลิงก์</span></button>
                {includeTimestamp && <button type="button" onClick={() => richEditor.current?.appendTimestamp()}><Plus size={15} aria-hidden="true" /><span>ไทม์แสตมป์</span></button>}
              </div>
              {imageLinkImportForm && <div data-upload-sidebar-link="">{imageLinkImportForm}</div>}
              {albumsPanel}
            </div>
          </aside>
        </>
      ) : (
        <aside data-upload-preview="" aria-label="ตัวอย่างคำอธิบายสำหรับผู้ชม">
          <div data-upload-preview-heading=""><Eye size={16} /><h2>ตัวอย่างผู้ชม</h2><span>อัปเดตทันที</span></div>
          {previewCard}
        </aside>
      )}
    </div>
        </div>
        <footer data-upload-dialog-footer="">
          <div>
            <span>{attachmentSummary}{isFullscreen && ` · ${description.length.toLocaleString()} ตัวอักษร`}{draftNote && <span data-upload-draft-note=""> · {draftNote}</span>}</span>
            {adding && <p role="status">{preparingLabel}</p>}
            {error && <p data-upload-error="" role="alert" tabIndex={-1}>{error}</p>}
          </div>
          <button className="brand-action" type="button" disabled={adding || saving} onClick={() => void closeEditor()}><Check size={16} aria-hidden="true" />เสร็จสิ้น</button>
        </footer>
      </div>
    </dialog>
  </div>;
}
