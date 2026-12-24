/**
 * Bounds shared by the whole-profile backup contract and the restore path.
 *
 * The archive ceiling and the import body's ceiling live beside the restore reader so the desktop bootstrap
 * does not pull the full browser contract (and its TypeBox dependency closure) into every composition fixture.
 */
export const MAX_PROFILE_BACKUP_IMPORT_DOCUMENT_BYTES = 128 * 1024 * 1024;
export const MAX_PROFILE_BACKUP_IMPORT_BODY_BYTES = MAX_PROFILE_BACKUP_IMPORT_DOCUMENT_BYTES * 2 + 8_192;
