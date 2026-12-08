import { common } from './common';
import { language } from './language';
import { shell } from './shell';
import { status } from './status';
import { update } from './update';
import { validation } from './validation';
import { member } from './member';
import { staff } from './staff';
import { auth } from './auth';
import { adminMembers } from './adminMembers';
import { adminFinance } from './adminFinance';
import { adminComms } from './adminComms';
import { adminOps } from './adminOps';
import { shared } from './shared';
import { activity } from './activity';
import { photo } from './photo';

/**
 * English: the source of truth for keys and placeholders. Ships in the main bundle.
 * Add a namespace: create ./<area>.ts (`export const <area> = { ... } as const;`), add it here, then add the
 * same namespace to ../hi/index.ts and ../mr/index.ts (typecheck and i18n.test.ts fail until you do).
 */
export const en = {
  common,
  language,
  shell,
  status,
  update,
  validation,
  member,
  staff,
  auth,
  adminMembers,
  adminFinance,
  adminComms,
  adminOps,
  shared,
  activity,
  photo,
} as const;
