import { useDeleteAccount } from "@workspace/api-client-react";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";

export function DeleteAccount() {
  const del = useDeleteAccount({
    mutation: {
      // A full reload clears everything the page remembered about the account.
      onSuccess: () => window.location.assign(import.meta.env.BASE_URL),
    },
  });

  return (
    <section className="mt-16 border-t border-border pt-8" data-testid="section-delete-account">
      <h2 className="text-xl font-medium">Delete account</h2>
      <p className="mt-2 max-w-prose text-sm leading-relaxed text-muted-foreground">
        This removes your account, your drafts, their citation results and any feedback you gave. It cannot be undone.
      </p>
      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button variant="outline" className="mt-5 rounded-sm border-destructive text-destructive hover:text-destructive" data-testid="button-delete-account">
            Delete my account and all my data
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete your account and all your data?</AlertDialogTitle>
            <AlertDialogDescription>
              Your account, drafts, citation results and feedback will be removed now. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {del.isError && (
            <p className="text-sm text-destructive" role="alert" data-testid="text-delete-error">
              Your account could not be deleted. Nothing was removed. Please try again.
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={del.isPending} data-testid="button-delete-cancel">Cancel</AlertDialogCancel>
            <Button variant="destructive" disabled={del.isPending} onClick={() => del.mutate()} data-testid="button-delete-confirm">
              {del.isPending ? "Deleting…" : "Delete everything"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
