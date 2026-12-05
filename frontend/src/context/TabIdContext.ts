import { createContext } from 'react';

/** The id of the bottom tab a component renders in (null outside the bottom panel). */
export const TabIdContext = createContext<string | null>(null);
