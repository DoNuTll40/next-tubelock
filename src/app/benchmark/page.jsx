import { notFound } from 'next/navigation';
import { getCachedServerSession } from '@/lib/access';
import BenchmarkClient from './BenchmarkClient';

export default async function BenchmarkPage() {
  if (!(await getCachedServerSession())?.canBenchmark) notFound();

  return <BenchmarkClient />;
}
