'use client';

import Image from 'next/image';
import { useEffect, useRef, useState } from 'react';
import { useTranslations, useLocale } from 'next-intl';
import { createPortal } from 'react-dom';
import { UploadedImage, UploadedAudio } from '@/hooks/useStep2Session';
import { MediaAnalysisError } from '@/lib/media-analysis-errors';
import { storyInputMaxBytes, storyInputLimitMiB, StoryInputTooLarge } from '@/lib/story-input-size';
import { useMediaUpload } from '@/hooks/useMediaUpload';
import styles from './Step2Page.module.css';

interface Props {
  preview?: boolean;
  imageLimit?: number;
  activeModal: 'images' | 'audio' | null;
  setActiveModal: (value: 'images' | 'audio' | null) => void;
  uploadedImages: UploadedImage[];
  setUploadedImages: React.Dispatch<React.SetStateAction<UploadedImage[]>>;
  uploadedAudio: UploadedAudio | null;
  setUploadedAudio: React.Dispatch<React.SetStateAction<UploadedAudio | null>>;
  saveToSession: () => void;
}

const modalSurfaceClass =
  'modal-box !bg-[#fff7e6] !bg-gradient-to-br !from-[#fff8e8] !to-[#f7deb8] border border-[#5e401a]/20 shadow-[0_18px_30px_rgba(74,48,14,0.13)]';

const stripLeadingTipsIcon = (value: string) => value.replace(/^\s*[📷📸🎤]\s*/u, '');

export default function MediaCapture({
  preview = false,
  imageLimit = 3,
  activeModal,
  setActiveModal,
  uploadedImages,
  setUploadedImages: commitImages,
  uploadedAudio,
  setUploadedAudio: commitAudio,
  saveToSession,
}: Props) {
  const MAX_IMAGES = Math.max(0, Math.min(3, imageLimit));
  const alive = useRef(true);
  const imageOperations = useRef(new Map<string, number>());
  const nextImageOperation = (id: string) => {
    const token = (imageOperations.current.get(id) ?? 0) + 1;
    imageOperations.current.set(id, token);
    return token;
  };
  const isCurrentImage = (id: string, token: number) =>
    alive.current && imageOperations.current.get(id) === token;
  const setUploadedImages: typeof commitImages = (value) => {
    if (alive.current) commitImages(value);
  };
  const setUploadedAudio: typeof commitAudio = (value) => {
    if (alive.current) commitAudio(value);
  };
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const t = useTranslations('StorySteps.step2');
  const locale = useLocale();
  const { uploadInput, analyzeImage } = useMediaUpload();

  const [oversizedKind, setOversizedKind] = useState<'images' | 'audio' | null>(null);
  const sizeMessage = t('alerts.fileTooLarge', { max: storyInputLimitMiB });
  const [isCapturing, setIsCapturing] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [detailsId, setDetailsId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const audioInputRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const cameraStream = useRef<MediaStream | null>(null);
  const currentModal = useRef(activeModal);
  useEffect(() => {
    currentModal.current = activeModal;
  }, [activeModal]);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const recordingStartedAt = useRef(0);

  // ---- Image upload + analysis pipeline -----------------------------------

  const updateImage = (id: string, patch: Partial<UploadedImage>) => {
    setUploadedImages((prev) => prev.map((img) => (img.id === id ? { ...img, ...patch } : img)));
  };

  const runAnalysis = async (id: string, objectPath: string, token: number) => {
    setUploadedImages((prev) =>
      prev.map((img) =>
        img.id === id
          ? {
              ...img,
              status: 'analyzing',
              error: undefined,
              errorCode: undefined,
              attempts: img.attempts + 1,
            }
          : img,
      ),
    );
    try {
      const metadata = await analyzeImage(objectPath, locale, id);
      if (isCurrentImage(id, token)) updateImage(id, { status: 'done', metadata });
    } catch (e) {
      if (!isCurrentImage(id, token)) return;
      updateImage(id, {
        status: 'error',
        errorCode: e instanceof MediaAnalysisError ? e.code : 'analysis_failed',
      });
    } finally {
      if (alive.current) saveToSession();
    }
  };

  const processImage = async (id: string, file: File, token: number) => {
    try {
      const { objectPath, publicUrl } = await uploadInput('image', file, id);
      if (!isCurrentImage(id, token)) return;
      updateImage(id, { objectPath, publicUrl });
      await runAnalysis(id, objectPath, token);
    } catch (e) {
      if (!isCurrentImage(id, token)) return;
      if (e instanceof StoryInputTooLarge) setOversizedKind('images');
      updateImage(id, {
        status: 'error',
        error: e instanceof Error ? e.message : 'Upload failed',
      });
      if (alive.current) saveToSession();
    }
  };

  const addImageFiles = (files: File[]) => {
    const slots = Math.max(0, MAX_IMAGES - uploadedImages.length);
    setOversizedKind(files.some((file) => file.size > storyInputMaxBytes) ? 'images' : null);
    files
      .filter((file) => file.size <= storyInputMaxBytes)
      .slice(0, slots)
      .forEach((file) => {
        const id = crypto.randomUUID();
        const reader = new FileReader();
        reader.onload = (e) => {
          if (!alive.current) return;
          const preview = (e.target?.result as string) || '';
          setUploadedImages((prev) =>
            [...prev, { id, file, preview, status: 'uploading' as const, attempts: 0 }].slice(
              0,
              MAX_IMAGES,
            ),
          );
          void processImage(id, file, nextImageOperation(id));
        };
        reader.readAsDataURL(file);
      });
  };

  const retryAnalysis = (id: string) => {
    const img = uploadedImages.find((i) => i.id === id);
    if (!img || img.status !== 'error') return;
    if (img.objectPath) {
      void runAnalysis(id, img.objectPath, nextImageOperation(id));
    } else if (img.file) {
      updateImage(id, { status: 'uploading', error: undefined });
      void processImage(id, img.file, nextImageOperation(id));
    }
  };

  const removeImage = (id: string) => {
    imageOperations.current.delete(id);
    setUploadedImages((prev) => prev.filter((i) => i.id !== id));
    saveToSession();
  };

  const handleImageUpload = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files;
    if (files) addImageFiles(Array.from(files));
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const startCamera = async () => {
    try {
      setIsCapturing(true);
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' },
      });
      if (!alive.current || currentModal.current !== 'images') {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      cameraStream.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        videoRef.current.play();
      } else {
        stream.getTracks().forEach((track) => track.stop());
      }
    } catch (error) {
      console.error('Error accessing camera:', error);
      alert(t('alerts.cameraIssue'));
      setIsCapturing(false);
    }
  };

  const capturePhoto = () => {
    if (videoRef.current && canvasRef.current && uploadedImages.length < MAX_IMAGES) {
      const video = videoRef.current;
      const canvas = canvasRef.current;
      const context = canvas.getContext('2d');
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      if (context) {
        context.drawImage(video, 0, 0);
        canvas.toBlob(
          (blob) => {
            if (blob) {
              const file = new File([blob], `captured-photo-${Date.now()}.jpg`, {
                type: 'image/jpeg',
              });
              addImageFiles([file]);
              if (uploadedImages.length >= MAX_IMAGES - 1) {
                stopCamera();
              }
            }
          },
          'image/jpeg',
          0.92,
        );
      }
    }
  };

  const stopCamera = () => {
    if (videoRef.current && videoRef.current.srcObject) {
      const stream = videoRef.current.srcObject as MediaStream;
      stream.getTracks().forEach((track) => track.stop());
      videoRef.current.srcObject = null;
    }
    setIsCapturing(false);
  };

  // ---- Audio upload --------------------------------------------------------

  const processAudio = async (file: File, preview: string, durationSeconds?: number) => {
    if (!alive.current) return;
    if (file.size > storyInputMaxBytes) {
      setOversizedKind('audio');
      return;
    }
    setOversizedKind(null);
    setUploadedAudio({ file, preview, status: 'uploading', durationSeconds });
    try {
      const { objectPath } = await uploadInput('audio', file);
      if (!alive.current) return;
      setUploadedAudio((prev) =>
        prev?.file === file && prev.preview === preview
          ? { ...prev, objectPath, status: 'done' }
          : prev,
      );
    } catch (e) {
      if (!alive.current) return;
      if (e instanceof StoryInputTooLarge) setOversizedKind('audio');
      setUploadedAudio((prev) =>
        prev?.file === file && prev.preview === preview
          ? { ...prev, status: 'error', error: e instanceof Error ? e.message : 'Upload failed' }
          : prev,
      );
    } finally {
      if (alive.current) saveToSession();
    }
  };

  const handleAudioUpload = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) {
      event.target.value = '';
      if (file.size > storyInputMaxBytes) {
        setOversizedKind('audio');
        return;
      }
      const reader = new FileReader();
      reader.onload = (e) => void processAudio(file, (e.target?.result as string) || '');
      reader.readAsDataURL(file);
    }
  };

  const clearAudio = () => {
    setUploadedAudio(null);
    if (audioInputRef.current) audioInputRef.current.value = '';
    saveToSession();
  };

  const startRecording = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!alive.current || currentModal.current !== 'audio') {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      const mediaRecorder = new MediaRecorder(stream);
      mediaRecorderRef.current = mediaRecorder;
      audioChunksRef.current = [];
      mediaRecorder.ondataavailable = (event) => {
        if (event.data.size > 0) audioChunksRef.current.push(event.data);
      };
      mediaRecorder.onstop = () => {
        if (!alive.current) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        const audioBlob = new Blob(audioChunksRef.current, { type: 'audio/wav' });
        const audioFile = new File([audioBlob], 'recorded-audio.wav', { type: 'audio/wav' });
        const audioUrl = URL.createObjectURL(audioBlob);
        void processAudio(
          audioFile,
          audioUrl,
          (performance.now() - recordingStartedAt.current) / 1000,
        );
        stream.getTracks().forEach((track) => track.stop());
      };
      recordingStartedAt.current = performance.now();
      mediaRecorder.start();
      setIsRecording(true);
    } catch (error) {
      console.error('Error accessing microphone:', error);
      alert(t('alerts.microphoneIssue'));
    }
  };

  const stopRecording = () => {
    if (mediaRecorderRef.current && isRecording) {
      mediaRecorderRef.current.stop();
      setIsRecording(false);
    }
  };

  useEffect(() => {
    if (activeModal !== 'images' && videoRef.current?.srcObject) {
      (videoRef.current.srcObject as MediaStream).getTracks().forEach((track) => track.stop());
      videoRef.current.srcObject = null;
      setIsCapturing(false);
    }
    if (activeModal !== 'audio' && mediaRecorderRef.current?.state === 'recording') {
      mediaRecorderRef.current.stop();
      setIsRecording(false);
    }
  }, [activeModal]);
  useEffect(
    () => () => {
      cameraStream.current?.getTracks().forEach((track) => track.stop());
      const recorder = mediaRecorderRef.current;
      if (recorder?.state === 'recording') recorder.stop();
      recorder?.stream.getTracks().forEach((track) => track.stop());
    },
    [],
  );

  // ---- Helpers -------------------------------------------------------------

  const statusLabel = (status: UploadedImage['status']) => {
    switch (status) {
      case 'uploading':
        return t('imageAnalysis.statusUploading');
      case 'analyzing':
        return t('imageAnalysis.statusAnalyzing');
      case 'done':
        return t('imageAnalysis.statusReady');
      case 'error':
        return t('imageAnalysis.statusFailed');
    }
  };

  const detailsImage = uploadedImages.find((i) => i.id === detailsId) || null;

  return (
    <>
      {activeModal === 'images' &&
        createPortal(
          <div
            className={`modal modal-open ${styles.step2Modal} ${preview ? styles.previewModal : ''}`}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label={preview ? t('guided.cards.addPhotos') : t('tabImage')}
              className={`${modalSurfaceClass} ${styles.step2ModalBox} ${preview ? styles.previewModalBox : ''} max-w-5xl w-11/12 flex flex-col`}
            >
              <div className="modal-header flex justify-between items-center mb-4">
                <h3 className={styles.modalTitle}>
                  <Image
                    src="/Papercut_icons/camera.webp"
                    alt=""
                    width={64}
                    height={64}
                    className={`${styles.modalTitleIcon} ${styles.cameraIcon}`}
                  />
                  {preview ? t('guided.cards.addPhotos') : t('tabImage')}
                </h3>
                <button
                  className="btn btn-sm btn-circle btn-ghost"
                  aria-label={preview ? t('guided.close') : t('actions.done')}
                  onClick={() => {
                    setActiveModal(null);
                    stopCamera();
                    if (alive.current) saveToSession();
                  }}
                >
                  ✕
                </button>
              </div>
              <div className="flex-1 overflow-y-auto">
                {uploadedImages.length > 0 && (
                  <div className="mb-6">
                    <h4 className="font-semibold mb-3">
                      {t('imageGalleryTitle', { count: uploadedImages.length })}
                    </h4>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                      {uploadedImages.map((img) => (
                        <div key={img.id} className="relative border rounded-lg overflow-hidden">
                          <div className="aspect-video bg-base-200 relative">
                            {img.preview ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img
                                src={img.preview}
                                alt="Story input"
                                className="object-cover w-full h-full"
                              />
                            ) : (
                              <div className="flex items-center justify-center w-full h-full text-4xl">
                                🖼️
                              </div>
                            )}
                            <button
                              className="btn btn-xs btn-circle btn-error absolute top-2 right-2"
                              onClick={() => removeImage(img.id)}
                              aria-label={t('actions.remove')}
                            >
                              ✕
                            </button>
                          </div>
                          <div className="p-2 space-y-2">
                            <div className="flex items-center gap-2 text-sm">
                              {(img.status === 'uploading' || img.status === 'analyzing') && (
                                <span className="loading loading-spinner loading-xs text-primary" />
                              )}
                              {img.status === 'done' && <span className="text-success">✓</span>}
                              {img.status === 'error' && <span className="text-error">⚠️</span>}
                              <span
                                className={
                                  img.status === 'error'
                                    ? 'text-error'
                                    : img.status === 'done'
                                      ? 'text-success'
                                      : 'text-gray-600'
                                }
                              >
                                {statusLabel(img.status)}
                              </span>
                            </div>
                            {img.status === 'error' && !img.objectPath && !img.errorCode && (
                              <p role="alert" className="text-error text-sm">
                                {img.error === 'invalid_image'
                                  ? t('alerts.invalidImageUpload')
                                  : t('alerts.uploadError')}
                              </p>
                            )}
                            {img.status === 'error' && img.errorCode && (
                              <p className="text-xs text-error" role="status">
                                {t(`imageAnalysis.errors.${img.errorCode}`)}
                              </p>
                            )}
                            <div className="flex gap-2">
                              {img.status === 'done' && (
                                <button
                                  className="btn btn-xs btn-outline"
                                  onClick={() => setDetailsId(img.id)}
                                >
                                  ℹ️ {t('imageAnalysis.viewDetails')}
                                </button>
                              )}
                              {img.status === 'error' &&
                                (img.errorCode === 'content_rejected' ||
                                img.errorCode === 'invalid_cache' ||
                                img.errorCode === 'unauthorized' ? null : img.objectPath ||
                                  img.file ? (
                                  <button
                                    className="btn btn-xs btn-primary"
                                    onClick={() => retryAnalysis(img.id)}
                                  >
                                    🔄 {t('imageAnalysis.retry')}
                                  </button>
                                ) : (
                                  <span className="text-xs text-error">
                                    {t('imageAnalysis.reselect')}
                                  </span>
                                ))}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                {uploadedImages.length < MAX_IMAGES && !isCapturing && (
                  <div className="text-center space-y-4">
                    <div className="flex flex-col sm:flex-row gap-4 justify-center">
                      <button className="btn btn-primary btn-lg" onClick={startCamera}>
                        <Image
                          src="/Papercut_icons/fa-camera-papercut.webp"
                          alt=""
                          width={24}
                          height={24}
                          aria-hidden="true"
                        />
                        {t('takePhoto')}
                      </button>
                      <button
                        className="btn btn-outline btn-lg"
                        onClick={() => fileInputRef.current?.click()}
                      >
                        <Image
                          src="/Papercut_icons/fa-image-papercut.webp"
                          alt=""
                          width={24}
                          height={24}
                          aria-hidden="true"
                        />
                        {t('uploadImage')}
                      </button>
                    </div>
                    <p className="text-gray-600">{t('imageHelp')}</p>
                  </div>
                )}
                {isCapturing && (
                  <div className="text-center space-y-4">
                    <video
                      ref={videoRef}
                      className="w-full max-w-md mx-auto rounded-lg border"
                      autoPlay
                      playsInline
                      muted
                    />
                    <div className="flex gap-4 justify-center">
                      <button
                        className="btn btn-primary btn-lg"
                        onClick={capturePhoto}
                        disabled={uploadedImages.length >= MAX_IMAGES}
                      >
                        {t('buttons.capture')}
                      </button>
                      <button className="btn btn-outline btn-lg" onClick={stopCamera}>
                        {t('buttons.cancel')}
                      </button>
                    </div>
                  </div>
                )}
                {oversizedKind === 'images' && (
                  <p role="alert" className="text-error">
                    {sizeMessage}
                  </p>
                )}
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  onChange={handleImageUpload}
                  multiple
                  className="hidden"
                />
                <canvas ref={canvasRef} className="hidden" />
                <div className="mt-6 p-4 bg-base-200 rounded-lg">
                  <h4 className="font-semibold mb-3 flex items-center gap-2">
                    <Image
                      src="/Papercut_icons/fa-camera-papercut.webp"
                      alt=""
                      width={20}
                      height={20}
                      aria-hidden="true"
                    />
                    {stripLeadingTipsIcon(t('photoTips.title'))}
                  </h4>
                  <ul className="text-sm space-y-1 list-disc list-inside">
                    {(t.raw('photoTips.tips') as string[]).map((tip: string, index: number) => (
                      <li key={index}>{tip}</li>
                    ))}
                  </ul>
                </div>
              </div>
              <div className="modal-action">
                <button
                  className="btn btn-primary"
                  onClick={() => {
                    setActiveModal(null);
                    stopCamera();
                    if (alive.current) saveToSession();
                  }}
                >
                  {t('actions.done')}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}

      {/* Image analysis details modal */}
      {activeModal === 'images' && detailsImage && (
        <ImageDetailsDialog
          onClose={() => setDetailsId(null)}
          title={t('imageAnalysis.detailsTitle')}
        >
          <div className={`${modalSurfaceClass} max-w-2xl`}>
            <div className="flex justify-between items-center mb-4">
              <h3 className="font-bold text-xl">ℹ️ {t('imageAnalysis.detailsTitle')}</h3>
              <button
                type="button"
                aria-label={t('actions.done')}
                className="btn btn-sm btn-circle btn-ghost"
                onClick={() => setDetailsId(null)}
              >
                ✕
              </button>
            </div>
            <div className="space-y-4 text-sm">
              <div>
                <span className="font-semibold">{t('imageAnalysis.typeLabel')}: </span>
                <span className="badge badge-outline">
                  {detailsImage.metadata?.overallImageContent || '—'}
                </span>
              </div>
              <div>
                <p className="font-semibold mb-1">{t('imageAnalysis.descriptionLabel')}</p>
                <p className="whitespace-pre-line text-gray-700">
                  {detailsImage.metadata?.description || '—'}
                </p>
              </div>
              <div>
                <p className="font-semibold mb-1">{t('imageAnalysis.textLabel')}</p>
                <p className="whitespace-pre-line text-gray-700">
                  {detailsImage.metadata?.text?.trim()
                    ? detailsImage.metadata.text
                    : t('imageAnalysis.noText')}
                </p>
              </div>
              <div>
                <p className="font-semibold mb-1">{t('imageAnalysis.charactersLabel')}</p>
                {detailsImage.metadata?.characters &&
                detailsImage.metadata.characters.length > 0 ? (
                  <ul className="list-disc list-inside space-y-1 text-gray-700">
                    {detailsImage.metadata.characters.map((c, i) => (
                      <li key={i}>
                        <span className="font-medium">{c.type || 'character'}</span>
                        {c.age ? ` · ${c.age}` : ''}
                        {c.physicalDescription ? ` — ${c.physicalDescription}` : ''}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-gray-700">{t('imageAnalysis.noCharacters')}</p>
                )}
              </div>
            </div>
            <div className="modal-action">
              <button className="btn btn-primary" onClick={() => setDetailsId(null)}>
                {t('actions.done')}
              </button>
            </div>
          </div>
        </ImageDetailsDialog>
      )}

      {activeModal === 'audio' &&
        createPortal(
          <div
            className={`modal modal-open ${styles.step2Modal} ${preview ? styles.previewModal : ''}`}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label={preview ? t('guided.cards.dictate') : t('tabRecord')}
              className={`${modalSurfaceClass} ${styles.step2ModalBox} ${preview ? styles.previewModalBox : ''} max-w-5xl w-11/12 flex flex-col`}
            >
              <div className="modal-header flex justify-between items-center mb-4">
                <h3 className={styles.modalTitle}>
                  <Image
                    src="/Papercut_icons/microphone.webp"
                    alt=""
                    width={64}
                    height={64}
                    className={`${styles.modalTitleIcon} ${styles.microphoneIcon}`}
                  />
                  {preview ? t('guided.cards.dictate') : t('tabRecord')}
                </h3>
                <button
                  className="btn btn-sm btn-circle btn-ghost"
                  data-close
                  aria-label={preview ? t('guided.close') : t('actions.done')}
                  onClick={() => setActiveModal(null)}
                >
                  ✕
                </button>
              </div>
              <div className="flex-1 overflow-y-auto">
                {!uploadedAudio && !isRecording && (
                  <div className="text-center space-y-4">
                    <div className="flex flex-col sm:flex-row gap-4 justify-center">
                      <button className="btn btn-primary btn-lg" onClick={startRecording}>
                        <Image
                          src="/Papercut_icons/fa-microphone-papercut.webp"
                          alt=""
                          width={24}
                          height={24}
                          aria-hidden="true"
                        />
                        {t('recordVoice')}
                      </button>
                      <button
                        className="btn btn-outline btn-lg"
                        onClick={() => audioInputRef.current?.click()}
                      >
                        📁 {t('uploadAudio')}
                      </button>
                    </div>
                    <p className="text-gray-600">{t('audioHelp')}</p>
                  </div>
                )}
                {isRecording && (
                  <div className="text-center space-y-4">
                    <div className="flex flex-col items-center space-y-4">
                      <div className="relative">
                        <div className="w-32 h-32 bg-red-500 rounded-full flex items-center justify-center animate-pulse">
                          <div className="text-white text-4xl">🎤</div>
                        </div>
                        <div className="absolute inset-0 rounded-full border-4 border-red-500 animate-ping"></div>
                      </div>
                      <p className="text-lg font-semibold text-red-600">{t('actions.recording')}</p>
                      <p className="text-gray-600">{t('recordingHelp')}</p>
                    </div>
                    <div className="flex gap-4 justify-center">
                      <button className="btn btn-error btn-lg" onClick={stopRecording}>
                        ⏹️ {t('actions.stopRecording')}
                      </button>
                    </div>
                  </div>
                )}
                {uploadedAudio && (
                  <div className="text-center space-y-4">
                    <div className="card bg-base-200">
                      <div className="card-body">
                        <div className="flex items-center justify-center mb-2">
                          <div className="text-6xl">🎵</div>
                        </div>
                        <div className="flex items-center justify-center gap-2 text-sm mb-2">
                          {uploadedAudio.status === 'uploading' && (
                            <span className="loading loading-spinner loading-xs text-primary" />
                          )}
                          {uploadedAudio.status === 'done' && (
                            <span className="text-success">✓</span>
                          )}
                          {uploadedAudio.status === 'error' && (
                            <span className="text-error">⚠️</span>
                          )}
                          <span
                            className={
                              uploadedAudio.status === 'error'
                                ? 'text-error'
                                : uploadedAudio.status === 'done'
                                  ? 'text-success'
                                  : 'text-gray-600'
                            }
                          >
                            {uploadedAudio.status === 'uploading'
                              ? t('imageAnalysis.statusUploading')
                              : uploadedAudio.status === 'done'
                                ? t('imageAnalysis.statusReady')
                                : t('imageAnalysis.statusFailed')}
                          </span>
                        </div>
                        {uploadedAudio.preview && (
                          <audio
                            src={uploadedAudio.preview}
                            onLoadedMetadata={(event) => {
                              const duration = event.currentTarget.duration;
                              const source = uploadedAudio.preview;
                              if (Number.isFinite(duration) && duration > 0) {
                                setUploadedAudio((previous) =>
                                  previous?.preview === source
                                    ? { ...previous, durationSeconds: duration }
                                    : previous,
                                );
                              }
                            }}
                            controls
                            className="w-full max-w-md mx-auto"
                          >
                            {t('audioSupport.notSupported')}
                          </audio>
                        )}
                        <div className="card-actions justify-center mt-2">
                          <button className="btn btn-outline btn-sm" onClick={clearAudio}>
                            🗑️ {t('actions.remove')}
                          </button>
                          <button className="btn btn-primary btn-sm" onClick={startRecording}>
                            🔄 {t('actions.recordAgain')}
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                )}
                {oversizedKind === 'audio' && (
                  <p role="alert" className="text-error">
                    {sizeMessage}
                  </p>
                )}
                <input
                  ref={audioInputRef}
                  type="file"
                  accept="audio/mp3,audio/mpeg,audio/wav,audio/m4a"
                  onChange={handleAudioUpload}
                  className="hidden"
                />
                <div className="mt-6 p-4 bg-base-200 rounded-lg">
                  <h4 className="font-semibold mb-3">
                    {stripLeadingTipsIcon(t('recordingTips.title'))}
                  </h4>
                  <ul className="text-sm space-y-1 list-disc list-inside">
                    {(t.raw('recordingTips.tips') as string[]).map((tip: string, index: number) => (
                      <li key={index}>{tip}</li>
                    ))}
                  </ul>
                </div>
              </div>
              <div className="modal-action">
                <button
                  className="btn btn-primary"
                  onClick={() => {
                    setActiveModal(null);
                    if (alive.current) saveToSession();
                  }}
                >
                  {t('actions.done')}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}

/** Native top-layer dialog stays above the gallery portal and owns keyboard focus. */
function ImageDetailsDialog({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    const previous = document.activeElement as HTMLElement | null;
    dialog?.showModal();
    return () => {
      dialog?.close();
      if (previous?.isConnected) previous.focus();
    };
  }, []);

  return createPortal(
    <dialog
      ref={ref}
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className={`modal modal-open ${styles.detailsModal}`}
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      {children}
    </dialog>,
    document.body,
  );
}
