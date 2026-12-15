/** The server rejected this computer's token (HTTP 401): it was removed from the team. */
export class LoginRemovedError extends Error {
  constructor() {
    super("This computer was removed from the team. Run `puffinwatch login` to connect it again.");
  }
}

/** The server answered 403 on a team upload: this computer's owner is not a team admin. */
export class NotTeamAdminError extends Error {
  constructor() {
    super("Cursor team usage stopped: only a team admin can send team usage. Run `puffinwatch cursor-key` on the admin's own computer.");
  }
}
