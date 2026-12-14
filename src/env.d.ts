declare namespace App {
  interface Locals {
    /** the request came straight to the workers.dev address (not through the public Pages proxy): pages are not indexed */
    direct?: boolean;
  }
}
