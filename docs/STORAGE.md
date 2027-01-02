# Storage

The Storage page lists the volumes of all servers, in the groups of the Apps page, with
the size and what uses each one. The Storage tab of a server has the same list for that
server. Servers measure their volumes about once an hour.

Folders of a server that a container can see are listed too, without a size. They are not
part of any total.

People see the volumes of their own projects. Everything else, also how full a server is,
needs `inventory.manage`.

## Deleting

- Only a volume that no container has can be deleted. A stopped container counts as well.
  The server looks again right before it deletes, and it never forces Docker to.
- Axilune Kloud remembers which app and project a volume belonged to. Admins of that project may
  delete what is left of its apps. Everything else needs "Delete unused volumes"
  (`volumes.delete`), which organization administrators always have.
- A volume that more than one project has used belongs to none of them.
- Volumes of Kloud itself, and the old copy of an app that moved to another server, cannot
  be deleted here.
- There is no way back. The last 20 deletions are listed with who did it.

Deleting an app keeps its volumes.
