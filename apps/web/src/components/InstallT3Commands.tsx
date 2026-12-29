import { T } from "gt-react";
import { DESKTOP_DOWNLOAD_URL } from "~/branding";
import { cn } from "~/lib/utils";

import { CommandBlock } from "./CommandBlock";

/** Setup steps for another computer: install Saturn, which adds `saturn`, then run `command`. */
export function InstallT3Commands({
  command,
  className,
}: {
  readonly command: string;
  readonly className?: string;
}) {
  return (
    <div className={cn("space-y-2", className)}>
      <p className="text-xs text-muted-foreground">
        <T>
          Install Saturn on that computer from the{" "}
          <a
            className="underline underline-offset-2 hover:text-foreground"
            href={DESKTOP_DOWNLOAD_URL}
            target="_blank"
            rel="noreferrer noopener"
          >
            releases page
          </a>
          , then run:
        </T>
      </p>
      <CommandBlock command={command} />
      <p className="text-xs text-muted-foreground">
        <T>
          Saturn adds the <code className="font-mono">saturn</code> command. If it is not found, add
          it from Saturn's Settings.
        </T>
      </p>
    </div>
  );
}
