import type { Dictionary } from '../../types';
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

/** मराठी (Marathi). Loaded on demand as its own chunk. Same namespaces as ../en/index.ts. */
const mr: Dictionary = {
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
};

export default mr;
