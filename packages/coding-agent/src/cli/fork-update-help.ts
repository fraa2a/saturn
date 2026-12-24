// `saturn update --help`: Pi's update command without the self-update, which a fork does not have.
import chalk from "chalk";
import { APP_DISPLAY_NAME, APP_NAME } from "../config.ts";

/** Print the help of the update command. */
export function printForkUpdateHelp(): void {
	console.log(`${chalk.bold("Usage:")}
  ${APP_NAME} update <source> | --extensions | --models [--approve|--no-approve]

Update installed packages or model catalogs. ${APP_DISPLAY_NAME} cannot update itself yet: update the checkout or package
that provides it.

Options:
  --extensions            Update installed packages
  --extension <source>    Update one package only (same as ${APP_NAME} update <source>)
  --models                Refresh model catalogs only
  -a, --approve           Trust project-local files for this command
  -na, --no-approve       Ignore project-local files for this command
`);
}
