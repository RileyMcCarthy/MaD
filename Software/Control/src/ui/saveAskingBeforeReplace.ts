/**
 * Save a named record to the data folder, asking the operator first when one
 * of that name is already saved. `save(overwrite)` follows the DataStore
 * contract: it resolves false when the name is taken and `overwrite` is not
 * set. `what` names the record for the prompt, e.g. `sample profile "AL-01"`.
 *
 * Resolves true once saved, false when the operator keeps the saved one.
 */
export async function saveAskingBeforeReplace(
  what: string,
  save: (overwrite: boolean) => Promise<boolean>,
): Promise<boolean> {
  if (await save(false)) return true;
  if (!window.confirm(`A ${what} is already saved. Replace it?`)) return false;
  return save(true);
}
