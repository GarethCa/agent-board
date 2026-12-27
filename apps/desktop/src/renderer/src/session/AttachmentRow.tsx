import { useLayoutEffect, useRef, type Ref } from 'react';
import { File as FileIcon, Folder, Image, X } from 'lucide-react';
import { ErrorText, IconButton, Spinner } from '../ui';
import { middleCut, sizeText, typeText, visibleName, type ShownAttachment } from './attachments';

interface AttachmentRowProps {
  attachments: readonly ShownAttachment[];
  ref?: Ref<HTMLUListElement>;
  /** What a message box does with one; a sent message's are only shown. */
  onRemove?(id: number): void;
  onRetry?(id: number): void;
}

/** The images and files going with a message, or gone with it: a small picture of each image, a chip for each file. */
export function AttachmentRow({ attachments, ref, onRemove, onRetry }: AttachmentRowProps) {
  if (attachments.length === 0) return null;
  return (
    <ul ref={ref} className="attachments" data-sent={onRemove === undefined || undefined} aria-label="Attachments">
      {attachments.map((attachment) => (
        <AttachmentItem key={attachment.id} attachment={attachment} onRemove={onRemove} onRetry={onRetry} />
      ))}
    </ul>
  );
}

function AttachmentItem({ attachment, onRemove, onRetry }: Pick<AttachmentRowProps, 'onRemove' | 'onRetry'> & { attachment: ShownAttachment }) {
  const { id, image, folder, status, picture, problem, again, gone, file } = attachment;
  const name = visibleName(attachment.name);
  const asPicture = image && status !== 'failed' && gone !== true;
  const Icon = image ? Image : folder ? Folder : FileIcon;
  return (
    <li className="attachment" data-testid="attachment" data-kind={asPicture ? 'image' : 'file'} data-status={status} title={name}>
      {asPicture && picture !== undefined ? <Picture picture={picture} name={name} /> : <Icon className="attachment-icon" aria-hidden />}
      <span className={asPicture ? 'visually-hidden' : 'attachment-text'}>
        <Name name={name} />
        {status === 'failed' ? (
          <ErrorText className="attachment-detail">{problem}</ErrorText>
        ) : (
          <span className="attachment-detail">{status === 'copying' ? 'Copying…' : folder || file === undefined ? typeText(attachment) : `${typeText(attachment)}, ${sizeText(file.size)}`}</span>
        )}
      </span>
      {status === 'copying' && <Spinner />}
      {status === 'failed' && again && onRetry && (
        <button type="button" className="attachment-again" aria-label={`Try again: ${name}`} onClick={() => onRetry(id)}>
          Try again
        </button>
      )}
      {onRemove && <IconButton className="attachment-remove" size="xs" icon={<X />} aria-label={`Remove ${name}`} onClick={() => onRemove(id)} />}
    </li>
  );
}

/** A file's name on one line, cut in its middle where there is no room for it all. */
function Name({ name }: { name: string }) {
  const [start, end] = middleCut(name);
  return (
    <span className="attachment-name">
      <span className="ui-truncate">{start}</span>
      <span>{end}</span>
    </span>
  );
}

function Picture({ picture, name }: { picture: ImageBitmap; name: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    canvas.current?.getContext('2d')?.drawImage(picture, 0, 0);
  }, [picture]);
  return <canvas ref={canvas} className="attachment-picture" width={picture.width} height={picture.height} role="img" aria-label={name} />;
}
