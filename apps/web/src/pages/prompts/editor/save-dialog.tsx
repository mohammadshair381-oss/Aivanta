import { SaveIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

/** Asks for an optional change note, then saves a new version. */
export function SaveVersionDialog({
  nextVersion,
  disabled,
  pending,
  onSave,
}: {
  nextVersion: number;
  disabled: boolean;
  pending: boolean;
  /** Resolves true when saved (the dialog then closes). */
  onSave: (note: string) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const id = useId();
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setNote('');
      }}
    >
      <DialogTrigger asChild>
        <Button type="button" disabled={disabled}>
          <SaveIcon aria-hidden="true" />
          Save version
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <form
          className="space-y-6"
          onSubmit={(event) => {
            event.preventDefault();
            void onSave(note).then((saved) => saved && setOpen(false));
          }}
        >
          <DialogHeader>
            <DialogTitle>Save version {nextVersion}</DialogTitle>
            <DialogDescription>
              Versions are permanent; you can compare or restore them later.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1">
            <Label htmlFor={id}>Change note (optional)</Label>
            <Input
              id={id}
              value={note}
              maxLength={500}
              onChange={(e) => setNote(e.target.value)}
              placeholder="What changed?"
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? 'Saving…' : 'Save'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
