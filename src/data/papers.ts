import type { ChatMessage, Paper } from '../types/paper';
import demoPapers from './demoPapers.json';

export const INITIAL_PAPERS: Paper[] = demoPapers as Paper[];

export const INITIAL_CHATS: Record<string, ChatMessage[]> = {};
