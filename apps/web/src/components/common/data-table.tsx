import {
  ArrowDownIcon,
  ArrowUpDownIcon,
  ArrowUpIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  SearchIcon,
} from 'lucide-react';
import { type ReactNode, useId, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { cn } from '@/lib/utils';
import { EmptyState, ErrorState, TableSkeleton } from './states';

export interface DataTableColumn<T> {
  id: string;
  header: string;
  cell: (row: T) => ReactNode;
  /** Enables sorting on this column. */
  sortValue?: (row: T) => string | number | null | undefined;
  className?: string;
  /** Hide on narrow screens to avoid horizontal scrolling of less important data. */
  hideBelow?: 'sm' | 'md' | 'lg';
}

export interface DataTableProps<T> {
  columns: DataTableColumn<T>[];
  data: T[] | undefined;
  getRowId: (row: T) => string;
  /** Accessible description of the table (rendered visually hidden). */
  caption: string;
  isLoading?: boolean;
  error?: unknown;
  onRetry?: () => void;
  /** Text used by the search box; omit to hide search. */
  searchText?: (row: T) => string;
  searchPlaceholder?: string;
  /** Extra filter controls rendered next to the search box. */
  toolbar?: ReactNode;
  /** Shown when there is no data at all. */
  empty: ReactNode;
  initialSort?: { id: string; direction: 'asc' | 'desc' };
  pageSizeOptions?: number[];
}

const HIDE_CLASSES = {
  sm: 'hidden sm:table-cell',
  md: 'hidden md:table-cell',
  lg: 'hidden lg:table-cell',
} as const;

function compare(a: string | number | null | undefined, b: string | number | null | undefined) {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  return typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b));
}

export function DataTable<T>({
  columns,
  data,
  getRowId,
  caption,
  isLoading,
  error,
  onRetry,
  searchText,
  searchPlaceholder = 'Search…',
  toolbar,
  empty,
  initialSort,
  pageSizeOptions = [10, 25, 50],
}: DataTableProps<T>) {
  const searchId = useId();
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState(initialSort ?? null);
  const [pageSize, setPageSize] = useState(pageSizeOptions[0] ?? 10);
  const [page, setPage] = useState(1);

  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    let result = data ?? [];
    if (needle && searchText) result = result.filter((row) => searchText(row).toLowerCase().includes(needle));
    const column = sort ? columns.find((c) => c.id === sort.id) : undefined;
    if (sort && column?.sortValue) {
      const getValue = column.sortValue;
      result = [...result].sort(
        (a, b) => compare(getValue(a), getValue(b)) * (sort.direction === 'asc' ? 1 : -1),
      );
    }
    return result;
  }, [data, query, searchText, sort, columns]);

  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
  const currentPage = Math.min(page, pageCount);
  const visible = rows.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  const toggleSort = (id: string) => {
    setSort((current) =>
      current?.id === id
        ? { id, direction: current.direction === 'asc' ? 'desc' : 'asc' }
        : { id, direction: 'asc' },
    );
  };

  const showToolbar = Boolean(searchText || toolbar);

  return (
    <div className="space-y-3">
      {showToolbar ? (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          {searchText ? (
            <div className="relative w-full sm:max-w-xs">
              <label htmlFor={searchId} className="sr-only">
                {searchPlaceholder}
              </label>
              <SearchIcon
                className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                id={searchId}
                type="search"
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setPage(1);
                }}
                placeholder={searchPlaceholder}
                className="pl-8"
              />
            </div>
          ) : null}
          {toolbar ? <div className="flex flex-wrap items-center gap-2">{toolbar}</div> : null}
        </div>
      ) : null}

      {error ? (
        <ErrorState error={error} onRetry={onRetry} />
      ) : isLoading ? (
        <TableSkeleton columns={Math.min(columns.length, 5)} />
      ) : (data?.length ?? 0) === 0 ? (
        empty
      ) : rows.length === 0 ? (
        <EmptyState title="No results" description="Nothing matches your search or filters." />
      ) : (
        <>
          <div data-table-container className="overflow-x-auto rounded-lg border">
            <Table>
              <TableCaption className="sr-only">{caption}</TableCaption>
              <TableHeader>
                <TableRow>
                  {columns.map((column) => {
                    const active = sort?.id === column.id;
                    const ariaSort = active
                      ? sort?.direction === 'asc'
                        ? 'ascending'
                        : 'descending'
                      : undefined;
                    return (
                      <TableHead
                        key={column.id}
                        aria-sort={column.sortValue ? (ariaSort ?? 'none') : undefined}
                        className={cn(column.hideBelow && HIDE_CLASSES[column.hideBelow], column.className)}
                      >
                        {column.sortValue ? (
                          <button
                            type="button"
                            onClick={() => toggleSort(column.id)}
                            className="-ml-1 inline-flex items-center gap-1 rounded px-1 py-0.5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                          >
                            {column.header}
                            {active ? (
                              sort?.direction === 'asc' ? (
                                <ArrowUpIcon className="size-3.5" aria-hidden="true" />
                              ) : (
                                <ArrowDownIcon className="size-3.5" aria-hidden="true" />
                              )
                            ) : (
                              <ArrowUpDownIcon className="size-3.5 opacity-50" aria-hidden="true" />
                            )}
                            <span className="sr-only">, sort</span>
                          </button>
                        ) : (
                          column.header
                        )}
                      </TableHead>
                    );
                  })}
                </TableRow>
              </TableHeader>
              <TableBody>
                {visible.map((row) => (
                  <TableRow key={getRowId(row)}>
                    {columns.map((column) => (
                      <TableCell
                        key={column.id}
                        className={cn(
                          // Wrap long text instead of widening the table (shadcn cells default to nowrap).
                          'whitespace-normal',
                          column.hideBelow && HIDE_CLASSES[column.hideBelow],
                          column.className,
                        )}
                      >
                        {column.cell(row)}
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>

          <nav
            aria-label="Pagination"
            className="flex flex-col gap-2 text-sm text-muted-foreground sm:flex-row sm:items-center sm:justify-between"
          >
            <p aria-live="polite">
              {(currentPage - 1) * pageSize + 1}–{Math.min(currentPage * pageSize, rows.length)} of{' '}
              {rows.length}
            </p>
            <div className="flex items-center gap-2">
              <Select
                value={String(pageSize)}
                onValueChange={(value) => {
                  setPageSize(Number(value));
                  setPage(1);
                }}
              >
                <SelectTrigger size="sm" aria-label="Rows per page" className="w-[110px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {pageSizeOptions.map((option) => (
                    <SelectItem key={option} value={String(option)}>
                      {option} / page
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button
                variant="outline"
                size="icon"
                onClick={() => setPage(currentPage - 1)}
                disabled={currentPage <= 1}
                aria-label="Previous page"
              >
                <ChevronLeftIcon aria-hidden="true" />
              </Button>
              <span className="tabular-nums">
                {currentPage} / {pageCount}
              </span>
              <Button
                variant="outline"
                size="icon"
                onClick={() => setPage(currentPage + 1)}
                disabled={currentPage >= pageCount}
                aria-label="Next page"
              >
                <ChevronRightIcon aria-hidden="true" />
              </Button>
            </div>
          </nav>
        </>
      )}
    </div>
  );
}
