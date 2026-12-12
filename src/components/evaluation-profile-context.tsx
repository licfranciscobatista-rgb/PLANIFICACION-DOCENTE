'use client';
import { createContext, useContext } from 'react';
import { defaultEvaluationProfile, type EvaluationProfileConfig } from '@/lib/evaluation-profile';

const fallback = defaultEvaluationProfile().config;
export const EvaluationProfileContext = createContext<EvaluationProfileConfig>(fallback);
export function useEvaluationProfile(): EvaluationProfileConfig {
  return useContext(EvaluationProfileContext);
}
