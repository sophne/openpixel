/* Every table. Only src/db/ may import this (eslint.config.js): the rest of the server reads and writes through the
   repositories in src/db/repos, which take the actor and scope each query to what that actor may see. */
import * as auth from './auth';
import * as app from './app';

export const authSchema = auth;
export { auth, app };
