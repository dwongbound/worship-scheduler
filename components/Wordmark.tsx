import { APP_NAME } from "@/lib/brand";

// The product's name beside or under the mark, as plain text in the page's own
// typeface. Size it with a text class (`className="text-lg"`).

export default function Wordmark({ className = "text-lg" }: { className?: string }) {
  return (
    <span className={`font-bold tracking-tight text-gray-900 dark:text-gray-100 ${className}`}>
      {APP_NAME}
    </span>
  );
}
