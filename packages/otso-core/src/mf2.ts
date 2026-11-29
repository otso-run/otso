/** Micropub's mf2 JSON: the one post vocabulary every plugin reads and writes. */
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Properties = Record<string, Json[]>;
export interface UpdateOperations {
	replace?: Properties;
	add?: Properties;
	delete?: Properties | string[];
}
