import { useEffect, useRef, useState } from "react";
import { geocode, type GeocodeResult } from "../api";

interface Props {
  onSelect: (result: GeocodeResult) => void;
}

export function SearchBar({ onSelect }: Props) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<GeocodeResult[]>([]);
  const [open, setOpen] = useState(false);
  const debounce = useRef<number>();

  useEffect(() => {
    window.clearTimeout(debounce.current);
    if (query.trim().length < 3) {
      setResults([]);
      return;
    }
    debounce.current = window.setTimeout(async () => {
      try {
        const found = await geocode(query.trim());
        setResults(found);
        setOpen(true);
      } catch {
        setResults([]);
      }
    }, 400);
    return () => window.clearTimeout(debounce.current);
  }, [query]);

  return (
    <div className="search">
      <input
        type="text"
        placeholder="Search a place on Earth…"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onFocus={() => results.length > 0 && setOpen(true)}
      />
      {open && results.length > 0 && (
        <ul className="search-results">
          {results.map((r, i) => (
            <li
              key={i}
              onClick={() => {
                onSelect(r);
                setOpen(false);
                setQuery("");
              }}
            >
              {r.name}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
