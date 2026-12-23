package app;

import jakarta.servlet.*;
import jakarta.servlet.http.*;
import java.io.File;
import java.io.IOException;
import java.nio.file.*;
import org.springframework.core.env.Environment;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

/** Check the request before the servlet starts spooling multipart data to disk. */
@Component
final class UploadGuard extends OncePerRequestFilter {
    private final WorkspaceSettings settings;
    private final Path root;
    private long reserved;

    UploadGuard(WorkspaceSettings settings, Environment env) {
        this.settings = settings;
        root = Path.of(env.getProperty("DATASET_ROOT","target/fixtures")).toAbsolutePath();
    }

    // Path-based transfer copies the staged file into the dataset directory.
    // Leave room for both copies if they occupy the same filesystem.
    static long capacity(long staging, long datasets, boolean shared) {
        return shared ? Math.min(staging, datasets) / 2 : Math.min(staging, datasets);
    }

    private synchronized boolean reserve(Path temp, long size) throws IOException {
        Files.createDirectories(root);
        var staging = Files.getFileStore(temp);
        var datasets = Files.getFileStore(root);
        long free = capacity(staging.getUsableSpace(),datasets.getUsableSpace(),staging.equals(datasets));
        if (size > free - reserved) return false;
        reserved += size;
        return true;
    }

    private static void reject(HttpServletResponse response, int status, String message) throws IOException {
        response.setStatus(status);
        response.setContentType("application/json");
        response.getWriter().write("{\"error\":\"" + message + "\"}");
    }

    @Override protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response,
                                               FilterChain chain) throws IOException, ServletException {
        String type = request.getContentType();
        if (type == null || !type.regionMatches(true,0,"multipart/",0,10)) {
            chain.doFilter(request,response);
            return;
        }
        long size = request.getContentLengthLong();
        if (size < 0) {
            reject(response,411,"Specify the upload length so available disk space can be checked.");
            return;
        }
        var limits = settings.values();
        // Allow multipart headers here. The controller checks the exact file size.
        if (size - 65536 > limits.uploadBytes()) {
            reject(response,413,"This file exceeds the current upload limit of " + limits.uploadMb()
                + " MB. Adjust it in Settings under Dataset uploads.");
            return;
        }
        var temp = (File) request.getServletContext().getAttribute(ServletContext.TEMPDIR);
        if (!reserve(temp.toPath(),size)) {
            reject(response,507,"Insufficient disk space for the temporary file and the saved database.");
            return;
        }
        try {
            chain.doFilter(request,response);
        } finally {
            synchronized (this) { reserved -= size; }
        }
    }
}
